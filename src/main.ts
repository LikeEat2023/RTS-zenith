import './ui/styles.css';
import { RTSController } from './game/controller';
import { TacticalAudio } from './render/audio';
import { GameRenderer } from './render/renderer';
import { SkirmishAI } from './sim/ai';
import { GameSimulation, SIM_DT } from './sim/simulation';
import { GameConfig, SimEvent, TeamId } from './sim/types';
import { GameHUD } from './ui/hud';

const canvas = document.querySelector<HTMLCanvasElement>('#game-canvas')!;
const worldOverlay = document.querySelector<HTMLElement>('#world-overlay')!;
const selectionBox = document.querySelector<HTMLElement>('#selection-box')!;
const hudRoot = document.querySelector<HTMLElement>('#hud-root')!;
const menuRoot = document.querySelector<HTMLElement>('#menu-root')!;

const renderer = new GameRenderer(canvas, worldOverlay);
const audio = new TacticalAudio();

let sim: GameSimulation | null = null;
let ais: SkirmishAI[] = [];
let paused = false;
let accumulator = 0;
let lastFrameTime = performance.now();

const hud = new GameHUD(hudRoot, menuRoot, {
  onStartMatch: (config: GameConfig) => startMatch(config),
  onReturnToMenu: () => returnToMenu(),
  onTogglePause: () => togglePause(),
});

const controller = new RTSController(renderer, audio, selectionBox, {
  onStatusMessage: (msg, severity) => hud.pushToast(msg, severity ?? 'info'),
  onTogglePause: () => togglePause(),
});

function startMatch(config: GameConfig): GameSimulation {
  audio.unlock();
  const nextSim = new GameSimulation(config);
  sim = nextSim;
  ais = nextSim.activePlayerIds
    .filter((id) => nextSim.players[id].controller === 'ai')
    .map((id) => new SkirmishAI(id, nextSim.players[id].aiDifficulty));
  paused = false;
  accumulator = 0;

  renderer.resetForMatch(nextSim);
  controller.attachSimulation(nextSim);
  hud.mountBattleHUD(nextSim, controller, renderer, audio);

  (window as unknown as Record<string, unknown>).__ZENITH__ = {
    sim: nextSim,
    controller,
    renderer,
  };
  return nextSim;
}

function returnToMenu(): void {
  sim = null;
  ais = [];
  paused = false;
  controller.attachSimulation(null);
  hud.showStartMenu();
}

function togglePause(): void {
  if (!sim || sim.winner !== null) return;
  paused = !paused;
  hud.setPaused(paused);
}

function processEvents(activeSim: GameSimulation, events: SimEvent[]): void {
  const me = activeSim.localPlayerId;
  const isAllied = (t: TeamId) => activeSim.isAllied(me, t);
  const getColorHex = (t: TeamId) => activeSim.getPlayerColorHex(t);

  for (const ev of events) {
    let visible = true;
    if ('pos' in ev && ev.pos) {
      visible = activeSim.fog.isPosVisible(me, ev.pos);
    } else if (ev.type === 'weapon_fire') {
      visible = activeSim.fog.isPosVisible(me, ev.from) || activeSim.fog.isPosVisible(me, ev.to);
    } else if (ev.type === 'execution') {
      visible = activeSim.fog.isPosVisible(me, ev.victimPos) || isAllied(ev.team);
    }

    renderer.vfx.handleEvent(ev, visible, isAllied, getColorHex);
    audio.playEvent(ev, visible, isAllied, me);

    if (ev.type === 'alert' && ev.team === me) {
      controller.lastAlertPos = ev.pos;
      hud.pushToast(ev.message, ev.severity, ev.pos);
    }
  }
}

function frame(now: number): void {
  const dt = Math.min(0.1, (now - lastFrameTime) / 1000);
  lastFrameTime = now;

  if (sim) {
    if (!paused && sim.winner === null) {
      accumulator += dt;
      let steps = 0;
      while (accumulator >= SIM_DT && steps < 5) {
        for (const a of ais) a.update(sim, SIM_DT);
        sim.step(SIM_DT);
        processEvents(sim, sim.consumeEvents());
        accumulator -= SIM_DT;
        steps++;
      }
    }

    controller.updateCamera(dt);
    renderer.render(
      sim,
      paused ? 0 : dt,
      controller.selectedSquadIds,
      controller.selectedBuildingId,
      controller.getAbilityPreview(),
      controller.getPlacementPreview(),
      controller.getCoverPreview(),
      controller.getSquadGroupMap()
    );
    hud.update(sim, controller, renderer);
  } else {
    const t = now * 0.00016;
    const cx = renderer.currentMap.width * 0.5;
    const cz = renderer.currentMap.height * 0.5;
    renderer.camTarget.set(cx + Math.cos(t) * 65, 0, cz + Math.sin(t * 0.8) * 35);
    renderer.camDistance = 86;
    renderer.camYaw = Math.sin(t * 0.5) * 0.3;
    renderer.updateCameraTransform();
    renderer.renderer.render(renderer.scene, renderer.camera);
  }

  requestAnimationFrame(frame);
}

window.addEventListener('resize', () => renderer.resize());

// Boot into the Zenith Skirmish Menu (or optional quick-launch query param for testing)
const params = new URLSearchParams(window.location.search);
const autoFaction = params.get('autostart');
if (autoFaction === 'felswand' || autoFaction === 'vesp' || autoFaction === 'xiscars') {
  const autoMode = params.get('mode') === 'annihilation' ? 'annihilation' : 'skirmish_vp';
  const activeSim = startMatch({
    playerFaction: autoFaction,
    gameMode: autoMode,
    difficulty: 'normal',
  });
  const selMode = params.get('select');
  if (selMode === 'hq') {
    controller.selectHQ(false);
  } else if (selMode === 'fels_showcase') {
    // Showcase Felswand F2/F3/Arsenal/Pillbox + Barbed Wire + Transport Drill + Rompemuros + Zapadores build UI!
    activeSim.resources[0].req = 950;
    activeSim.resources[0].alloy = 600;
    activeSim.resources[0].nacar = 320;
    const sap = activeSim.squads.find((s) => s.team === 0 && s.defId === 'felswand_zapadores')!;
    const placeAndFinish = (kind: 'tier2' | 'tier3' | 'arsenal' | 'pillbox', pos: { x: number; z: number }) => {
      activeSim.dispatch({ type: 'build_structure', team: 0, squadId: sap.id, kind, targetPos: pos });
      const b = activeSim.buildings[activeSim.buildings.length - 1];
      b.built = true;
      b.buildProgress = 1;
      b.hp = b.maxHp;
    };
    placeAndFinish('arsenal', { x: 24, z: 92 });
    placeAndFinish('tier2', { x: 42, z: 92 });
    placeAndFinish('tier3', { x: 44, z: 128 });
    placeAndFinish('pillbox', { x: 66, z: 108 });
    activeSim.dispatch({
      type: 'build_wire',
      team: 0,
      squadId: sap.id,
      targetPos: { x: 64, z: 120 },
      facingAngle: Math.PI / 2,
    });
    if (activeSim.wires[0]) {
      activeSim.wires[0].built = true;
      activeSim.wires[0].buildProgress = 1;
    }
    activeSim.nav.rebuildDynamicLayers(activeSim.buildings, activeSim.wires);
    activeSim.spawnSquad(0, 'felswand_transporte', { x: 56, z: 104 });
    activeSim.spawnSquad(0, 'felswand_rompemuros', { x: 57, z: 114 });
    sap.order = { type: 'idle' };
    sap.path = [];
    for (let i = 0; i < 6; i++) activeSim.step(SIM_DT);
    controller.selectOnlySquad(sap.id, false);
    controller.focusPosition({ x: 52, z: 110 });
    renderer.camDistance = 54;
    renderer.updateCameraTransform();
  } else if (selMode === 'vesp_showcase') {
    // Showcase Vesp Fumigador, Hunter, Escarabajo de Mando + 10-man Propaganda Levas + Arsenal F4 + White Phosphorus button!
    activeSim.resources[0].req = 950;
    activeSim.resources[0].alloy = 600;
    activeSim.resources[0].nacar = 320;
    const sap = activeSim.squads.find((s) => s.team === 0 && s.defId === 'vesp_zapadores')!;
    const placeAndFinish = (kind: 'tier2' | 'tier3' | 'arsenal', pos: { x: number; z: number }) => {
      activeSim.dispatch({ type: 'build_structure', team: 0, squadId: sap.id, kind, targetPos: pos });
      const b = activeSim.buildings[activeSim.buildings.length - 1];
      b.built = true;
      b.buildProgress = 1;
      b.hp = b.maxHp;
    };
    placeAndFinish('arsenal', { x: 24, z: 92 });
    placeAndFinish('tier2', { x: 42, z: 92 });
    placeAndFinish('tier3', { x: 44, z: 128 });
    activeSim.nav.rebuildDynamicLayers(activeSim.buildings, activeSim.wires);
    activeSim.upgrades[0].add('vesp_white_phosphorus');
    activeSim.upgrades[0].add('vesp_war_propaganda');
    activeSim.upgrades[0].add('vesp_assault_rifles');
    const levas = activeSim.spawnSquad(0, 'vesp_levas', { x: 64, z: 112 });
    const fumi = activeSim.spawnSquad(0, 'vesp_fumigador', { x: 56, z: 102 });
    const hunter = activeSim.spawnSquad(0, 'vesp_hunter', { x: 56, z: 120 });
    const scarab = activeSim.spawnSquad(0, 'vesp_escarabajo', { x: 64, z: 108 });
    sap.order = { type: 'idle' };
    sap.path = [];
    for (let i = 0; i < 12; i++) activeSim.step(SIM_DT);
    if (params.get('tab') === 'f4') {
      controller.selectBuildingByKind('arsenal', false);
    } else {
      controller.selectOnlySquad(scarab.id, false);
    }
    void levas;
    void fumi;
    void hunter;
    controller.focusPosition({ x: 59, z: 111 });
    renderer.camDistance = 42;
    renderer.updateCameraTransform();
  }
  if (params.get('cam') === 'mid') {
    controller.focusPosition({ x: 180, z: 110 });
  }
} else {
  hud.showStartMenu();
}
requestAnimationFrame(frame);
