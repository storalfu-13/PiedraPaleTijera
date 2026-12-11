import { initializeApp } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-app.js";
import { getAuth, signInAnonymously, signInWithCustomToken, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-auth.js";
import { getFirestore, doc, setDoc, getDocs, deleteDoc, collection } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-firestore.js";

// --- Configuración de Firebase para Guardar y Cargar Partidas ---
const appId = typeof __app_id !== 'undefined' ? __app_id : 'default-rps-app';
let db = null;
let auth = null;
let currentUser = null;

async function initCloudStorage() {
    try {
        if (typeof __firebase_config === 'undefined') return;
        const firebaseConfig = JSON.parse(__firebase_config);
        const app = initializeApp(firebaseConfig);
        auth = getAuth(app);
        db = getFirestore(app);

        if (typeof __initial_auth_token !== 'undefined' && __initial_auth_token) {
            await signInWithCustomToken(auth, __initial_auth_token);
        } else {
            await signInAnonymously(auth);
        }

        onAuthStateChanged(auth, (user) => {
            currentUser = user;
        });
    } catch (err) {
        console.error("Error inicializando almacenamiento:", err);
    }
}

initCloudStorage();

async function cloudSaveGame(gameSnapshot) {
    if (!db || !currentUser) {
        showToast('⚠️', 'Conectando servicio de guardado, intenta de nuevo...');
        return false;
    }
    try {
        const saveId = `save_${Date.now()}`;
        const saveRef = doc(db, 'artifacts', appId, 'users', currentUser.uid, 'saved_games', saveId);
        await setDoc(saveRef, {
            ...gameSnapshot,
            savedAt: Date.now()
        });
        return true;
    } catch (err) {
        console.error("Error al guardar partida:", err);
        return false;
    }
}

async function cloudListGames() {
    if (!db || !currentUser) return [];
    try {
        const colRef = collection(db, 'artifacts', appId, 'users', currentUser.uid, 'saved_games');
        const snapshot = await getDocs(colRef);
        const saves = [];
        snapshot.forEach(docSnap => {
            saves.push({ id: docSnap.id, ...docSnap.data() });
        });
        saves.sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
        return saves;
    } catch (err) {
        console.error("Error cargando partidas:", err);
        return [];
    }
}

async function cloudDeleteGame(saveId) {
    if (!db || !currentUser) return false;
    try {
        const docRef = doc(db, 'artifacts', appId, 'users', currentUser.uid, 'saved_games', saveId);
        await deleteDoc(docRef);
        return true;
    } catch (err) {
        console.error("Error eliminando partida:", err);
        return false;
    }
}

// --- Estado Global del Juego ---
const MAX_SURVIVAL_LIVES = 5;

const state = {
    opponentMode: 'cpu', // 'cpu' | 'pvp'
    p1Name: 'Jugador 1',
    p2Name: 'Jugador 2',
    p1PendingChoice: null,
    p2PendingChoice: null,
    playerScore: 0,
    cpuScore: 0,
    draws: 0,
    streak: 0,
    bestStreak: 0,
    totalRounds: 0,
    mode: 'free', // 'free' | 'bo3' | 'bo5' | 'survival'
    p1Lives: MAX_SURVIVAL_LIVES,
    p2Lives: MAX_SURVIVAL_LIVES,
    isMatchFinished: false,
    isAnimating: false,
    soundEnabled: true,
    history: []
};

let pendingExitAfterSave = false;

const menuConfig = {
    opponentMode: 'cpu',
    ruleMode: 'free'
};

const CHOICES = {
    piedra: {
        name: 'Piedra',
        emoji: '🪨',
        beats: 'tijera',
        winText: 'La Piedra aplasta a la Tijera'
    },
    papel: {
        name: 'Papel',
        emoji: '📄',
        beats: 'piedra',
        winText: 'El Papel envuelve a la Piedra'
    },
    tijera: {
        name: 'Tijera',
        emoji: '✂️',
        beats: 'papel',
        winText: 'La Tijera corta el Papel'
    }
};

const CHOICE_KEYS = Object.keys(CHOICES);

// --- Sintetizador de Efectos de Sonido (Web Audio API) ---
let audioCtx = null;

function playTone(type) {
    if (!state.soundEnabled) return;
    try {
        if (!audioCtx) {
            audioCtx = new (window.AudioContext || window.webkitAudioContext)();
        }
        if (audioCtx.state === 'suspended') {
            audioCtx.resume();
        }

        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        osc.connect(gain);
        gain.connect(audioCtx.destination);

        const now = audioCtx.currentTime;

        if (type === 'shake') {
            osc.type = 'triangle';
            osc.frequency.setValueAtTime(180, now);
            osc.frequency.exponentialRampToValueAtTime(110, now + 0.12);
            gain.gain.setValueAtTime(0.15, now);
            gain.gain.exponentialRampToValueAtTime(0.01, now + 0.12);
            osc.start(now);
            osc.stop(now + 0.13);
        } else if (type === 'win') {
            osc.type = 'sine';
            osc.frequency.setValueAtTime(523.25, now);
            osc.frequency.setValueAtTime(659.25, now + 0.1);
            osc.frequency.setValueAtTime(783.99, now + 0.2);
            gain.gain.setValueAtTime(0.18, now);
            gain.gain.exponentialRampToValueAtTime(0.01, now + 0.45);
            osc.start(now);
            osc.stop(now + 0.46);
        } else if (type === 'lose') {
            osc.type = 'sawtooth';
            osc.frequency.setValueAtTime(300, now);
            osc.frequency.linearRampToValueAtTime(150, now + 0.35);
            gain.gain.setValueAtTime(0.12, now);
            gain.gain.exponentialRampToValueAtTime(0.01, now + 0.35);
            osc.start(now);
            osc.stop(now + 0.36);
        } else if (type === 'draw') {
            osc.type = 'sine';
            osc.frequency.setValueAtTime(340, now);
            osc.frequency.setValueAtTime(340, now + 0.15);
            gain.gain.setValueAtTime(0.12, now);
            gain.gain.exponentialRampToValueAtTime(0.01, now + 0.25);
            osc.start(now);
            osc.stop(now + 0.26);
        } else if (type === 'lock') {
            osc.type = 'sine';
            osc.frequency.setValueAtTime(440, now);
            osc.frequency.exponentialRampToValueAtTime(660, now + 0.09);
            gain.gain.setValueAtTime(0.12, now);
            gain.gain.exponentialRampToValueAtTime(0.01, now + 0.09);
            osc.start(now);
            osc.stop(now + 0.1);
        }
    } catch (e) {
        // Ignorar errores de audio en navegadores restrictivos
    }
}

function toggleSound() {
    state.soundEnabled = !state.soundEnabled;
    const btn = document.getElementById('sound-toggle');
    btn.textContent = state.soundEnabled ? '🔊' : '🔇';
}

// --- Toast de Notificación ---
let toastTimeout = null;
function showToast(icon, message) {
    const toast = document.getElementById('toast-notification');
    document.getElementById('toast-icon').textContent = icon;
    document.getElementById('toast-message').textContent = message;
    toast.classList.remove('hidden');
    toast.classList.add('flex');

    if (toastTimeout) clearTimeout(toastTimeout);
    toastTimeout = setTimeout(() => {
        toast.classList.add('hidden');
        toast.classList.remove('flex');
    }, 3000);
}

// --- Navegación del Menú Principal ---
function selectMenuOpponent(opp) {
    menuConfig.opponentMode = opp;
    const cpuBtn = document.getElementById('menu-opp-cpu');
    const pvpBtn = document.getElementById('menu-opp-pvp');
    const p2Container = document.getElementById('menu-p2-container');

    if (opp === 'cpu') {
        cpuBtn.className = 'neo-btn p-4 rounded-2xl bg-gradient-to-br from-blue-500 to-indigo-600 text-left flex items-center gap-3.5 text-white';
        cpuBtn.querySelector('div > div:last-child').className = 'text-xs text-blue-100';
        pvpBtn.className = 'neo-btn p-4 rounded-2xl bg-slate-50 hover:bg-white text-left flex items-center gap-3.5 text-slate-800';
        pvpBtn.querySelector('div > div:last-child').className = 'text-xs text-slate-500';
        p2Container.classList.add('hidden');
    } else {
        pvpBtn.className = 'neo-btn p-4 rounded-2xl bg-gradient-to-br from-indigo-500 to-purple-600 text-left flex items-center gap-3.5 text-white';
        pvpBtn.querySelector('div > div:last-child').className = 'text-xs text-indigo-100';
        cpuBtn.className = 'neo-btn p-4 rounded-2xl bg-slate-50 hover:bg-white text-left flex items-center gap-3.5 text-slate-800';
        cpuBtn.querySelector('div > div:last-child').className = 'text-xs text-slate-500';
        p2Container.classList.remove('hidden');
    }
}

function selectMenuRule(rule) {
    menuConfig.ruleMode = rule;
    document.querySelectorAll('.menu-rule-btn').forEach(btn => {
        btn.className = 'menu-rule-btn neo-btn p-3 rounded-2xl bg-slate-50 hover:bg-white text-slate-800 text-center';
    });
    const activeBtn = document.getElementById(`menu-rule-${rule}`);
    if (rule === 'survival') {
        activeBtn.className = 'menu-rule-btn neo-btn p-3 rounded-2xl bg-gradient-to-br from-rose-500 to-pink-600 text-white text-center';
    } else {
        activeBtn.className = 'menu-rule-btn neo-btn p-3 rounded-2xl bg-gradient-to-br from-blue-500 to-indigo-600 text-white text-center';
    }
}

function startNewGameFromMenu() {
    const p1Val = document.getElementById('menu-p1-name').value.trim();
    const p2Val = document.getElementById('menu-p2-name').value.trim();
    state.p1Name = p1Val || 'Jugador 1';
    state.p2Name = p2Val || 'Jugador 2';

    document.getElementById('p1-name-input').value = state.p1Name;
    document.getElementById('p2-name-input').value = state.p2Name;

    showGameScreen();
    state.mode = menuConfig.ruleMode;
    setOpponentMode(menuConfig.opponentMode);
}

function showGameScreen() {
    document.getElementById('start-screen').classList.add('hidden');
    document.getElementById('game-container').classList.remove('hidden');
    document.getElementById('keyboard-hints').classList.remove('hidden');
}

function returnToMainMenu() {
    document.getElementById('game-container').classList.add('hidden');
    document.getElementById('keyboard-hints').classList.add('hidden');
    document.getElementById('start-screen').classList.remove('hidden');
}

function handleReturnToMenuClick() {
    if (state.isAnimating) return;

    if (state.isMatchFinished || state.totalRounds === 0) {
        returnToMainMenu();
        return;
    }

    document.getElementById('exit-confirm-modal').classList.remove('hidden');
}

function closeExitConfirmModal() {
    document.getElementById('exit-confirm-modal').classList.add('hidden');
}

function exitWithoutSaving() {
    closeExitConfirmModal();
    returnToMainMenu();
}

function saveAndExitToMenu() {
    closeExitConfirmModal();
    pendingExitAfterSave = true;
    openSaveModal();
}

// --- Guardar y Cargar Partidas ---
function openSaveModal() {
    if (state.isAnimating) return;
    const inputEl = document.getElementById('custom-save-name');
    const p1Display = state.opponentMode === 'pvp' ? state.p1Name : 'Jugador';
    const p2Display = state.opponentMode === 'pvp' ? state.p2Name : 'CPU';
    inputEl.value = `${p1Display} vs ${p2Display} (Ronda #${state.totalRounds})`;
    document.getElementById('save-modal').classList.remove('hidden');
    setTimeout(() => {
        inputEl.focus();
        inputEl.select();
    }, 50);
}

function closeSaveModal() {
    document.getElementById('save-modal').classList.add('hidden');
    pendingExitAfterSave = false;
}

async function confirmSaveGame() {
    const inputEl = document.getElementById('custom-save-name');
    const customName = inputEl.value.trim() || 'Partida sin nombre';
    const confirmBtn = document.getElementById('confirm-save-btn');
    confirmBtn.disabled = true;

    const snapshot = {
        saveName: customName,
        opponentMode: state.opponentMode,
        p1Name: state.p1Name,
        p2Name: state.p2Name,
        playerScore: state.playerScore,
        cpuScore: state.cpuScore,
        draws: state.draws,
        streak: state.streak,
        bestStreak: state.bestStreak,
        totalRounds: state.totalRounds,
        mode: state.mode,
        p1Lives: state.p1Lives,
        p2Lives: state.p2Lives,
        isMatchFinished: state.isMatchFinished,
        historyJson: JSON.stringify(state.history)
    };

    const ok = await cloudSaveGame(snapshot);
    confirmBtn.disabled = false;

    if (ok) {
        const shouldExit = pendingExitAfterSave;
        closeSaveModal();
        showToast('💾', `Partida "${customName}" guardada`);
        if (shouldExit) {
            returnToMainMenu();
        }
    } else {
        showToast('❌', 'No se pudo guardar la partida');
    }
}

async function openLoadModal() {
    const modal = document.getElementById('load-modal');
    const listEl = document.getElementById('saved-games-list');
    modal.classList.remove('hidden');
    listEl.innerHTML = `<div class="text-center py-8 text-sm text-slate-400">Cargando partidas guardadas...</div>`;

    const saves = await cloudListGames();

    if (!saves || saves.length === 0) {
        listEl.innerHTML = `
            <div class="text-center py-8 text-sm text-slate-400">
                No tienes partidas guardadas todavía. Inicia una partida y presiona "Guardar".
            </div>
        `;
        return;
    }

    const modeNames = {
        free: 'Libre',
        bo3: 'Mejor de 3',
        bo5: 'Mejor de 5',
        survival: '❤️ Supervivencia'
    };

    window._cachedSaves = saves;

    listEl.innerHTML = saves.map((s, idx) => {
        const dateStr = s.savedAt ? new Date(s.savedAt).toLocaleString('es-ES', { dateStyle: 'short', timeStyle: 'short' }) : 'Reciente';
        const p2Display = s.opponentMode === 'pvp' ? (s.p2Name || 'Jugador 2') : 'CPU';
        const p1Display = s.opponentMode === 'pvp' ? (s.p1Name || 'Jugador 1') : 'Tú';
        const titleDisplay = s.saveName ? s.saveName : `${p1Display} vs ${p2Display}`;
        const extraInfo = s.mode === 'survival'
            ? `Vidas: ${s.p1Lives ?? 5} ❤️ vs ${s.p2Lives ?? 5} ❤️`
            : `Marcador: ${s.playerScore} - ${s.cpuScore}`;

        return `
            <div class="flex items-center justify-between gap-3 p-3.5 rounded-2xl bg-slate-50/90 border border-slate-200/80 shadow-[4px_4px_10px_rgba(148,163,184,0.15),-2px_-2px_6px_rgba(255,255,255,0.9)]">
                <div class="flex flex-col gap-0.5 min-w-0">
                    <div class="flex items-center gap-2">
                        <span class="text-xs font-bold px-2.5 py-0.5 rounded-full bg-blue-50 text-blue-600">
                            ${modeNames[s.mode] || 'Libre'}
                        </span>
                        <span class="text-xs font-medium text-slate-400 truncate">${dateStr}</span>
                    </div>
                    <div class="font-display font-bold text-sm text-slate-800 truncate mt-1">
                        ${titleDisplay}
                    </div>
                    <div class="text-xs font-medium text-slate-500">
                        ${p1Display} vs ${p2Display} · ${extraInfo} · Ronda #${s.totalRounds || 0}
                    </div>
                </div>
                <div class="flex items-center gap-2 shrink-0">
                    <button onclick="loadSavedGameByIndex(${idx})" class="neo-btn px-3.5 py-2 rounded-xl bg-gradient-to-br from-emerald-400 to-teal-500 text-white text-xs font-bold">
                        Cargar
                    </button>
                    <button onclick="deleteSavedGameById('${s.id}')" title="Eliminar partida" class="neo-btn p-2 rounded-xl bg-white hover:bg-rose-50 text-rose-500 text-xs font-bold">
                        🗑️
                    </button>
                </div>
            </div>
        `;
    }).join('');
}

function closeLoadModal() {
    document.getElementById('load-modal').classList.add('hidden');
}

function loadSavedGameByIndex(idx) {
    const saved = window._cachedSaves && window._cachedSaves[idx];
    if (!saved) return;

    state.opponentMode = saved.opponentMode || 'cpu';
    state.p1Name = saved.p1Name || 'Jugador 1';
    state.p2Name = saved.p2Name || 'Jugador 2';
    state.playerScore = saved.playerScore || 0;
    state.cpuScore = saved.cpuScore || 0;
    state.draws = saved.draws || 0;
    state.streak = saved.streak || 0;
    state.bestStreak = saved.bestStreak || 0;
    state.totalRounds = saved.totalRounds || 0;
    state.mode = saved.mode || 'free';
    state.p1Lives = typeof saved.p1Lives === 'number' ? saved.p1Lives : MAX_SURVIVAL_LIVES;
    state.p2Lives = typeof saved.p2Lives === 'number' ? saved.p2Lives : MAX_SURVIVAL_LIVES;
    state.isMatchFinished = Boolean(saved.isMatchFinished);
    state.p1PendingChoice = null;
    state.p2PendingChoice = null;
    state.isAnimating = false;

    try {
        state.history = saved.historyJson ? JSON.parse(saved.historyJson) : [];
    } catch (e) {
        state.history = [];
    }

    document.getElementById('p1-name-input').value = state.p1Name;
    document.getElementById('p2-name-input').value = state.p2Name;

    closeLoadModal();
    showGameScreen();
    applyLoadedStateToUI();
    showToast('📂', 'Partida cargada con éxito');
}

async function deleteSavedGameById(saveId) {
    const ok = await cloudDeleteGame(saveId);
    if (ok) {
        showToast('🗑️', 'Partida eliminada');
        openLoadModal();
    }
}

function updateActiveModeBadge() {
    const badge = document.getElementById('active-mode-badge');
    if (!badge) return;
    const oppText = state.opponentMode === 'pvp' ? '👥 1 vs 1' : '🤖 CPU';
    const modeMap = {
        free: '♾️ Libre',
        bo3: '🥉 Mejor de 3',
        bo5: '🏆 Mejor de 5',
        survival: '❤️ Supervivencia'
    };
    badge.textContent = `${oppText} · ${modeMap[state.mode] || '♾️ Libre'}`;
}

function applyLoadedStateToUI() {
    const isPvp = state.opponentMode === 'pvp';

    updateActiveModeBadge();

    const pvpBar = document.getElementById('pvp-names-bar');
    const headerSub = document.getElementById('header-subtitle');
    if (isPvp) {
        pvpBar.classList.remove('hidden');
        headerSub.textContent = 'Duelo Local: Jugador 1 vs Jugador 2';
    } else {
        pvpBar.classList.add('hidden');
        headerSub.textContent = 'Desafía a la Inteligencia Artificial';
    }

    document.getElementById('match-over-overlay').classList.add('hidden');
    clearArenaHighlights();
    document.getElementById('player-hand').textContent = '🤜';
    document.getElementById('cpu-hand').textContent = '🤜';
    document.getElementById('player-choice-label').textContent = isPvp ? 'Eligiendo...' : 'Listo';
    document.getElementById('cpu-choice-label').textContent = 'Esperando';

    document.getElementById('score-p1-label').textContent = isPvp ? state.p1Name : 'Tus Victorias';
    document.getElementById('score-p2-label').textContent = isPvp ? state.p2Name : 'Computadora';
    document.getElementById('arena-p1-badge').textContent = isPvp ? state.p1Name : 'Tú';
    document.getElementById('arena-p2-badge').textContent = isPvp ? state.p2Name : 'CPU';
    document.getElementById('streak-label').textContent = isPvp ? 'Racha Activa' : 'Racha Actual';

    const titleEl = document.getElementById('result-title');
    titleEl.textContent = isPvp ? `Turno de ${state.p1Name}` : '¡Partida reanudada!';
    titleEl.className = 'font-display text-2xl sm:text-3xl font-extrabold text-slate-900';
    document.getElementById('result-subtitle').textContent = isPvp
        ? `${state.p1Name} elige primero en secreto`
        : 'Selecciona Piedra, Papel o Tijera para continuar';

    updateModeBannersUI();
    updateScoreboard();
    renderHistory();
    setButtonsDisabled(false);
    checkSeriesWinner();
}

// --- Gestión de Modo de Oponente y Nombres ---
function setOpponentMode(newOpponentMode) {
    state.opponentMode = newOpponentMode;
    updateActiveModeBadge();

    const pvpBar = document.getElementById('pvp-names-bar');
    const headerSub = document.getElementById('header-subtitle');
    const hintsEl = document.getElementById('keyboard-hints');

    if (newOpponentMode === 'pvp') {
        pvpBar.classList.remove('hidden');
        headerSub.textContent = 'Duelo Local: Jugador 1 vs Jugador 2';
        hintsEl.innerHTML = `
            <span class="text-blue-600 font-bold">${state.p1Name}:</span> 
            <kbd class="px-1.5 py-0.5 bg-slate-100 rounded-md border border-slate-200 text-slate-700 font-bold">A</kbd> Piedra · 
            <kbd class="px-1.5 py-0.5 bg-slate-100 rounded-md border border-slate-200 text-slate-700 font-bold">S</kbd> Papel · 
            <kbd class="px-1.5 py-0.5 bg-slate-100 rounded-md border border-slate-200 text-slate-700 font-bold">D</kbd> Tijera
            <span class="mx-2 text-slate-300">|</span>
            <span class="text-indigo-600 font-bold">${state.p2Name}:</span> 
            <kbd class="px-1.5 py-0.5 bg-slate-100 rounded-md border border-slate-200 text-slate-700 font-bold">J</kbd> Piedra · 
            <kbd class="px-1.5 py-0.5 bg-slate-100 rounded-md border border-slate-200 text-slate-700 font-bold">K</kbd> Papel · 
            <kbd class="px-1.5 py-0.5 bg-slate-100 rounded-md border border-slate-200 text-slate-700 font-bold">L</kbd> Tijera
        `;
    } else {
        pvpBar.classList.add('hidden');
        headerSub.textContent = 'Desafía a la Inteligencia Artificial';
        hintsEl.innerHTML = `
            Atajos de teclado: <kbd class="px-1.5 py-0.5 bg-slate-100 rounded-md border border-slate-200 text-slate-700 font-bold">1</kbd> Piedra · 
            <kbd class="px-1.5 py-0.5 bg-slate-100 rounded-md border border-slate-200 text-slate-700 font-bold">2</kbd> Papel · 
            <kbd class="px-1.5 py-0.5 bg-slate-100 rounded-md border border-slate-200 text-slate-700 font-bold">3</kbd> Tijera
        `;
    }

    resetGame();
}

function updatePlayerNames() {
    const p1Val = document.getElementById('p1-name-input').value.trim();
    const p2Val = document.getElementById('p2-name-input').value.trim();
    state.p1Name = p1Val || 'Jugador 1';
    state.p2Name = p2Val || 'Jugador 2';

    if (state.opponentMode === 'pvp') {
        document.getElementById('score-p1-label').textContent = state.p1Name;
        document.getElementById('score-p2-label').textContent = state.p2Name;
        document.getElementById('arena-p1-badge').textContent = state.p1Name;
        document.getElementById('arena-p2-badge').textContent = state.p2Name;
        document.getElementById('survival-p1-name').textContent = `Vidas de ${state.p1Name}`;
        document.getElementById('survival-p2-name').textContent = `Vidas de ${state.p2Name}`;

        if (!state.isAnimating && !state.p1PendingChoice) {
            document.getElementById('result-title').textContent = `Turno de ${state.p1Name}`;
        } else if (!state.isAnimating && state.p1PendingChoice) {
            document.getElementById('result-title').textContent = `Turno de ${state.p2Name}`;
        }
    }
}

// --- Manejador Unificado de Entrada (Clics en pantalla) ---
function handleChoiceInput(choice) {
    if (state.isAnimating) return;

    if (state.opponentMode === 'cpu') {
        const cpuChoice = CHOICE_KEYS[Math.floor(Math.random() * CHOICE_KEYS.length)];
        executeRoundAnimation(choice, cpuChoice);
        return;
    }

    if (!state.p1PendingChoice) {
        lockPlayer1Choice(choice);
    } else if (!state.p2PendingChoice) {
        lockPlayer2Choice(choice);
    }
}

function lockPlayer1Choice(choice) {
    state.p1PendingChoice = choice;
    playTone('lock');

    clearArenaHighlights();
    document.getElementById('player-hand').textContent = '🔒';
    document.getElementById('cpu-hand').textContent = '🤜';
    document.getElementById('player-hand-box').classList.add('bg-blue-50');
    document.getElementById('player-choice-label').textContent = '¡Jugada oculta!';
    document.getElementById('cpu-choice-label').textContent = 'Eligiendo...';

    const titleEl = document.getElementById('result-title');
    titleEl.textContent = `Turno de ${state.p2Name}`;
    titleEl.className = 'font-display text-2xl sm:text-3xl font-extrabold text-indigo-600 animate-reveal';
    document.getElementById('result-subtitle').textContent = `${state.p1Name} ya eligió en secreto. Ahora elige ${state.p2Name}.`;
}

function lockPlayer2Choice(choice) {
    state.p2PendingChoice = choice;
    playTone('lock');
    executeRoundAnimation(state.p1PendingChoice, state.p2PendingChoice);
}

function clearArenaHighlights() {
    const arenaCard = document.getElementById('arena-card');
    const playerBox = document.getElementById('player-hand-box');
    const cpuBox = document.getElementById('cpu-hand-box');

    arenaCard.classList.remove('glow-win', 'glow-lose', 'glow-draw');
    playerBox.classList.remove('bg-emerald-50', 'bg-rose-50', 'bg-amber-50', 'bg-blue-50');
    cpuBox.classList.remove('bg-emerald-50', 'bg-rose-50', 'bg-amber-50', 'bg-indigo-50');
}

// --- Lógica Principal de Ronda y Animación ---
function executeRoundAnimation(p1Choice, p2Choice) {
    if (state.isAnimating) return;

    state.isAnimating = true;
    setButtonsDisabled(true);
    clearArenaHighlights();

    const playerHand = document.getElementById('player-hand');
    const cpuHand = document.getElementById('cpu-hand');

    playerHand.textContent = '🤜';
    cpuHand.textContent = '🤜';
    playerHand.classList.remove('animate-reveal');
    cpuHand.classList.remove('animate-reveal');

    document.getElementById('result-title').textContent = 'Piedra, Papel...';
    document.getElementById('result-title').className = 'font-display text-2xl sm:text-3xl font-extrabold text-slate-900';
    document.getElementById('result-subtitle').textContent = '¡Tijera!';
    document.getElementById('player-choice-label').textContent = 'Preparando...';
    document.getElementById('cpu-choice-label').textContent = 'Preparando...';

    void playerHand.offsetWidth;
    playerHand.classList.add('animate-shake-player');
    cpuHand.classList.add('animate-shake-cpu');

    playTone('shake');
    setTimeout(() => playTone('shake'), 550);

    setTimeout(() => {
        playerHand.classList.remove('animate-shake-player');
        cpuHand.classList.remove('animate-shake-cpu');

        state.p1PendingChoice = null;
        state.p2PendingChoice = null;

        revealResult(p1Choice, p2Choice);
    }, 1100);
}

function revealResult(playerChoice, cpuChoice) {
    const playerData = CHOICES[playerChoice];
    const cpuData = CHOICES[cpuChoice];
    const isPvp = state.opponentMode === 'pvp';
    const p1Label = isPvp ? state.p1Name : 'Tú';
    const p2Label = isPvp ? state.p2Name : 'La computadora';

    const playerHand = document.getElementById('player-hand');
    const cpuHand = document.getElementById('cpu-hand');
    const arenaCard = document.getElementById('arena-card');
    const playerBox = document.getElementById('player-hand-box');
    const cpuBox = document.getElementById('cpu-hand-box');

    playerHand.textContent = playerData.emoji;
    cpuHand.textContent = cpuData.emoji;
    playerHand.classList.add('animate-reveal');
    cpuHand.classList.add('animate-reveal');

    document.getElementById('player-choice-label').textContent = playerData.name;
    document.getElementById('cpu-choice-label').textContent = cpuData.name;

    let outcome = 'draw';
    if (playerChoice === cpuChoice) {
        outcome = 'draw';
    } else if (playerData.beats === cpuChoice) {
        outcome = 'win';
    } else {
        outcome = 'lose';
    }

    state.totalRounds++;

    const titleEl = document.getElementById('result-title');
    const subtitleEl = document.getElementById('result-subtitle');

    if (outcome === 'win') {
        state.playerScore++;
        state.streak = isPvp ? (state.streak >= 0 ? state.streak + 1 : 1) : state.streak + 1;
        if (state.streak > state.bestStreak) state.bestStreak = state.streak;

        if (state.mode === 'survival') {
            state.p2Lives = Math.max(0, state.p2Lives - 1);
        }

        titleEl.textContent = isPvp ? `🎉 ¡${state.p1Name} gana la ronda!` : '🎉 ¡Ganaste la ronda!';
        titleEl.className = 'font-display text-2xl sm:text-3xl font-extrabold text-emerald-600 animate-reveal';
        subtitleEl.textContent = `${playerData.winText}.${state.mode === 'survival' ? ` (${p2Label} pierde 1 ❤️)` : ''}${isPvp ? ` · Ahora elige ${state.p1Name}` : ''}`;

        arenaCard.classList.add('glow-win');
        playerBox.classList.add('bg-emerald-50');
        playTone('win');
        triggerConfetti(false);

    } else if (outcome === 'lose') {
        state.cpuScore++;
        state.streak = isPvp ? (state.streak <= 0 ? state.streak - 1 : -1) : 0;

        if (state.mode === 'survival') {
            state.p1Lives = Math.max(0, state.p1Lives - 1);
        }

        titleEl.textContent = isPvp ? `🎉 ¡${state.p2Name} gana la ronda!` : '💻 La computadora gana';
        titleEl.className = `font-display text-2xl sm:text-3xl font-extrabold ${isPvp ? 'text-indigo-600' : 'text-rose-500'} animate-reveal`;
        subtitleEl.textContent = `${cpuData.winText}.${state.mode === 'survival' ? ` (${p1Label} pierde 1 ❤️)` : ''}${isPvp ? ` · Ahora elige ${state.p1Name}` : ''}`;

        arenaCard.classList.add('glow-lose');
        cpuBox.classList.add('bg-rose-50');
        playTone(isPvp ? 'win' : 'lose');
        if (isPvp) triggerConfetti(false);

    } else {
        state.draws++;

        titleEl.textContent = '🤝 ¡Empate técnico!';
        titleEl.className = 'font-display text-2xl sm:text-3xl font-extrabold text-amber-600 animate-reveal';
        subtitleEl.textContent = `${p1Label} y ${p2Label} eligieron ${playerData.name}.${isPvp ? ` · Ahora elige ${state.p1Name}` : ''}`;

        arenaCard.classList.add('glow-draw');
        playerBox.classList.add('bg-amber-50');
        cpuBox.classList.add('bg-amber-50');
        playTone('draw');
    }

    updateScoreboard();
    renderSurvivalLives();
    addHistoryItem(playerChoice, cpuChoice, outcome);

    const seriesEnded = checkSeriesWinner();

    if (!seriesEnded) {
        state.isAnimating = false;
        setButtonsDisabled(false);
    }
}

// --- Gestión de Modos y Fin de Serie ---
function renderSurvivalLives() {
    const p1Container = document.getElementById('p1-hearts-container');
    const p2Container = document.getElementById('p2-hearts-container');
    if (!p1Container || !p2Container) return;

    const buildHeartsHTML = (lives) => {
        let html = '';
        for (let i = 0; i < MAX_SURVIVAL_LIVES; i++) {
            if (i < lives) {
                html += `<span class="inline-block transition-transform duration-300">❤️</span>`;
            } else {
                html += `<span class="inline-block heart-lost">🤍</span>`;
            }
        }
        return html;
    };

    p1Container.innerHTML = buildHeartsHTML(state.p1Lives);
    p2Container.innerHTML = buildHeartsHTML(state.p2Lives);
}

function updateModeBannersUI() {
    const banner = document.getElementById('match-progress-banner');
    const modeLabel = document.getElementById('match-mode-label');
    const survivalBar = document.getElementById('survival-lives-bar');
    const isPvp = state.opponentMode === 'pvp';

    if (state.mode === 'free') {
        banner.classList.add('hidden');
        survivalBar.classList.add('hidden');
    } else if (state.mode === 'survival') {
        banner.classList.add('hidden');
        survivalBar.classList.remove('hidden');
        document.getElementById('survival-p1-name').textContent = isPvp ? `Vidas de ${state.p1Name}` : 'Tus Vidas';
        document.getElementById('survival-p2-name').textContent = isPvp ? `Vidas de ${state.p2Name}` : 'Vidas CPU';
        renderSurvivalLives();
    } else {
        survivalBar.classList.add('hidden');
        banner.classList.remove('hidden');
        const target = state.mode === 'bo3' ? 2 : 3;
        const max = state.mode === 'bo3' ? 3 : 5;
        modeLabel.textContent = `Modo: Mejor de ${max} (Primero en llegar a ${target} victorias)`;
    }
}

function checkSeriesWinner() {
    if (state.mode === 'free') return false;

    const isPvp = state.opponentMode === 'pvp';
    const overlay = document.getElementById('match-over-overlay');
    const icon = document.getElementById('match-over-icon');
    const title = document.getElementById('match-over-title');
    const desc = document.getElementById('match-over-desc');

    if (state.mode === 'survival') {
        if (state.p1Lives <= 0 || state.p2Lives <= 0) {
            state.isMatchFinished = true;
            const p1Survived = state.p2Lives <= 0;
            if (p1Survived) {
                icon.textContent = '🏆';
                title.textContent = isPvp ? `¡${state.p1Name} Sobrevivió!` : '¡Sobreviviste al Duelo!';
                title.className = 'font-display text-3xl sm:text-4xl font-extrabold text-emerald-600 mb-2';
                desc.textContent = isPvp
                    ? `${state.p2Name} se quedó sin vidas. ${state.p1Name} conserva ${state.p1Lives} ${state.p1Lives === 1 ? 'vida' : 'vidas'}.`
                    : `Dejaste a la computadora sin vidas y conservaste ${state.p1Lives} ${state.p1Lives === 1 ? 'vida' : 'vidas'}.`;
                triggerConfetti(true);
            } else {
                icon.textContent = isPvp ? '🏆' : '💔';
                title.textContent = isPvp ? `¡${state.p2Name} Sobrevivió!` : '¡Te quedaste sin vidas!';
                title.className = 'font-display text-3xl sm:text-4xl font-extrabold text-rose-500 mb-2';
                desc.textContent = isPvp
                    ? `${state.p1Name} perdió sus 5 vidas. ${state.p2Name} gana con ${state.p2Lives} ${state.p2Lives === 1 ? 'vida' : 'vidas'}.`
                    : `Perdiste tus 5 vidas en el modo Supervivencia. ¡Vuelve a intentarlo!`;
                if (isPvp) triggerConfetti(true);
            }

            setTimeout(() => {
                overlay.classList.remove('hidden');
            }, 650);
            return true;
        }
        return false;
    }

    const targetWins = state.mode === 'bo3' ? 2 : 3;
    const totalMaxRounds = state.mode === 'bo3' ? 3 : 5;

    if (state.playerScore >= targetWins || state.cpuScore >= targetWins) {
        state.isMatchFinished = true;
        const player1WonSeries = state.playerScore >= targetWins;

        if (player1WonSeries) {
            icon.textContent = '🏆';
            title.textContent = isPvp ? `¡${state.p1Name} gana la Serie!` : '¡Ganaste la Serie!';
            title.className = 'font-display text-3xl sm:text-4xl font-extrabold text-emerald-600 mb-2';
            desc.textContent = isPvp
                ? `${state.p1Name} derrotó a ${state.p2Name} (${state.playerScore} a ${state.cpuScore}) en Mejor de ${totalMaxRounds}.`
                : `Dominaste el modo Mejor de ${totalMaxRounds} con un marcador de ${state.playerScore} a ${state.cpuScore}.`;
            triggerConfetti(true);
        } else {
            icon.textContent = isPvp ? '🏆' : '🤖';
            title.textContent = isPvp ? `¡${state.p2Name} gana la Serie!` : 'La CPU ganó la Serie';
            title.className = 'font-display text-3xl sm:text-4xl font-extrabold text-rose-500 mb-2';
            desc.textContent = isPvp
                ? `${state.p2Name} derrotó a ${state.p1Name} (${state.cpuScore} a ${state.playerScore}) en Mejor de ${totalMaxRounds}.`
                : `La computadora alcanzó ${targetWins} victorias primero (${state.cpuScore} a ${state.playerScore}). ¡Inténtalo de nuevo!`;
            if (isPvp) triggerConfetti(true);
        }

        setTimeout(() => {
            overlay.classList.remove('hidden');
        }, 650);

        return true;
    }
    return false;
}

function resetGame() {
    state.playerScore = 0;
    state.cpuScore = 0;
    state.draws = 0;
    state.streak = 0;
    state.totalRounds = 0;
    state.p1Lives = MAX_SURVIVAL_LIVES;
    state.p2Lives = MAX_SURVIVAL_LIVES;
    state.isMatchFinished = false;
    state.isAnimating = false;
    state.p1PendingChoice = null;
    state.p2PendingChoice = null;
    state.history = [];

    const isPvp = state.opponentMode === 'pvp';

    document.getElementById('match-over-overlay').classList.add('hidden');
    clearArenaHighlights();

    document.getElementById('player-hand').textContent = '🤜';
    document.getElementById('cpu-hand').textContent = '🤜';
    document.getElementById('player-choice-label').textContent = isPvp ? 'Eligiendo...' : 'Listo';
    document.getElementById('cpu-choice-label').textContent = 'Esperando';

    document.getElementById('score-p1-label').textContent = isPvp ? state.p1Name : 'Tus Victorias';
    document.getElementById('score-p2-label').textContent = isPvp ? state.p2Name : 'Computadora';
    document.getElementById('arena-p1-badge').textContent = isPvp ? state.p1Name : 'Tú';
    document.getElementById('arena-p2-badge').textContent = isPvp ? state.p2Name : 'CPU';
    document.getElementById('streak-label').textContent = isPvp ? 'Racha Activa' : 'Racha Actual';

    const titleEl = document.getElementById('result-title');
    titleEl.textContent = isPvp ? `Turno de ${state.p1Name}` : '¡Elige tu jugada!';
    titleEl.className = 'font-display text-2xl sm:text-3xl font-extrabold text-slate-900';
    document.getElementById('result-subtitle').textContent = isPvp
        ? `${state.p1Name} elige primero en secreto (o usa teclas A/S/D y J/K/L)`
        : 'Selecciona Piedra, Papel o Tijera para comenzar';

    updateModeBannersUI();
    setButtonsDisabled(false);
    updateScoreboard();
    renderHistory();
}

// --- Actualización de UI ---
function updateScoreboard() {
    document.getElementById('score-player').textContent = state.playerScore;
    document.getElementById('score-draws').textContent = state.draws;
    document.getElementById('score-cpu').textContent = state.cpuScore;

    const absStreak = Math.abs(state.streak);
    document.getElementById('streak-count').textContent = absStreak;

    const fireEl = document.getElementById('streak-fire');
    if (absStreak >= 2) {
        fireEl.classList.remove('opacity-30');
        fireEl.classList.add('scale-125');
    } else {
        fireEl.classList.add('opacity-30');
        fireEl.classList.remove('scale-125');
    }

    document.getElementById('total-rounds-badge').textContent = `${state.totalRounds} ${state.totalRounds === 1 ? 'partida' : 'partidas'}`;
    document.getElementById('match-round-counter').textContent = `Rondas jugadas: ${state.totalRounds}`;
}

function addHistoryItem(playerChoice, cpuChoice, outcome) {
    state.history.unshift({
        round: state.totalRounds,
        player: CHOICES[playerChoice],
        cpu: CHOICES[cpuChoice],
        outcome,
        isPvp: state.opponentMode === 'pvp',
        p1Name: state.p1Name,
        p2Name: state.p2Name
    });

    if (state.history.length > 10) {
        state.history.pop();
    }

    renderHistory();
}

function renderHistory() {
    const container = document.getElementById('history-list');

    if (state.history.length === 0) {
        container.innerHTML = `
            <div class="text-center py-6 text-xs sm:text-sm font-medium text-slate-400">
                Aún no hay jugadas registradas. ¡Haz tu primer movimiento!
            </div>
        `;
        return;
    }

    container.innerHTML = state.history.map(item => {
        let badgeClass = 'bg-amber-50 text-amber-600';
        let badgeText = 'Empate';

        if (item.outcome === 'win') {
            badgeClass = 'bg-emerald-50 text-emerald-600';
            badgeText = item.isPvp ? `Ganó ${item.p1Name}` : 'Victoria';
        } else if (item.outcome === 'lose') {
            badgeClass = item.isPvp
                ? 'bg-indigo-50 text-indigo-600'
                : 'bg-rose-50 text-rose-500';
            badgeText = item.isPvp ? `Ganó ${item.p2Name}` : 'Derrota';
        }

        return `
            <div class="flex items-center justify-between px-3.5 py-2.5 rounded-2xl bg-slate-50/90 border border-slate-100 text-xs sm:text-sm animate-reveal">
                <span class="text-slate-400 font-bold w-10">#${item.round}</span>
                <div class="flex items-center gap-3 font-semibold">
                    <span class="text-slate-700">${item.player.emoji} ${item.player.name}</span>
                    <span class="text-slate-300 text-xs font-bold">VS</span>
                    <span class="text-slate-700">${item.cpu.emoji} ${item.cpu.name}</span>
                </div>
                <span class="px-3 py-0.5 rounded-full text-xs font-bold ${badgeClass} truncate max-w-[130px]">
                    ${badgeText}
                </span>
            </div>
        `;
    }).join('');
}

function setButtonsDisabled(disabled) {
    document.querySelectorAll('.choice-btn').forEach(btn => {
        btn.disabled = disabled;
    });
}

// --- Efectos Visuales (Confeti) ---
function triggerConfetti(isBigCelebration) {
    if (typeof confetti !== 'function') return;

    if (isBigCelebration) {
        confetti({
            particleCount: 110,
            spread: 80,
            origin: { y: 0.6 }
        });
        setTimeout(() => {
            confetti({
                particleCount: 70,
                angle: 60,
                spread: 55,
                origin: { x: 0 }
            });
            confetti({
                particleCount: 70,
                angle: 120,
                spread: 55,
                origin: { x: 1 }
            });
        }, 250);
    } else {
        confetti({
            particleCount: 40,
            spread: 55,
            origin: { y: 0.65 },
            colors: ['#34d399', '#818cf8', '#fbbf24']
        });
    }
}

// --- Soporte de Atajos de Teclado ---
document.addEventListener('keydown', (e) => {
    if (document.activeElement && document.activeElement.tagName === 'INPUT') return;
    if (state.isAnimating) return;
    if (!document.getElementById('match-over-overlay').classList.contains('hidden')) return;

    const key = e.key.toLowerCase();

    if (state.opponentMode === 'cpu') {
        if (key === '1') handleChoiceInput('piedra');
        if (key === '2') handleChoiceInput('papel');
        if (key === '3') handleChoiceInput('tijera');
        return;
    }

    const p1Map = { 'a': 'piedra', 's': 'papel', 'd': 'tijera' };
    const p2Map = { 'j': 'piedra', 'k': 'papel', 'l': 'tijera' };

    if (p1Map[key] && !state.p1PendingChoice) {
        if (!state.p2PendingChoice) {
            lockPlayer1Choice(p1Map[key]);
        } else {
            executeRoundAnimation(p1Map[key], state.p2PendingChoice);
        }
    } else if (p2Map[key] && !state.p2PendingChoice) {
        if (!state.p1PendingChoice) {
            state.p2PendingChoice = p2Map[key];
            playTone('lock');
            clearArenaHighlights();
            document.getElementById('cpu-hand').textContent = '🔒';
            document.getElementById('cpu-hand-box').classList.add('bg-indigo-50');
            document.getElementById('cpu-choice-label').textContent = '¡Jugada oculta!';
            document.getElementById('result-title').textContent = `Turno de ${state.p1Name}`;
            document.getElementById('result-subtitle').textContent = `${state.p2Name} ya eligió en secreto. Ahora elige ${state.p1Name}.`;
        } else {
            lockPlayer2Choice(p2Map[key]);
        }
    }
});

// --- Exponer funciones al ámbito global para los manejadores onclick del HTML ---
Object.assign(window, {
    selectMenuOpponent,
    selectMenuRule,
    startNewGameFromMenu,
    openLoadModal,
    closeLoadModal,
    loadSavedGameByIndex,
    deleteSavedGameById,
    openSaveModal,
    closeSaveModal,
    confirmSaveGame,
    handleReturnToMenuClick,
    closeExitConfirmModal,
    exitWithoutSaving,
    saveAndExitToMenu,
    toggleSound,
    resetGame,
    updatePlayerNames,
    handleChoiceInput,
    showToast
});
