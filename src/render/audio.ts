import { SimEvent, TeamId } from '../sim/types';

export class TacticalAudio {
  private ctx: AudioContext | null = null;
  private muted = false;
  private lastShotTime = 0;
  private lastMgTime = 0;
  private lastRicochetTime = 0;

  isMuted(): boolean {
    return this.muted;
  }

  toggleMute(): boolean {
    this.muted = !this.muted;
    return this.muted;
  }

  unlock(): void {
    if (!this.ctx && typeof window !== 'undefined' && 'AudioContext' in window) {
      this.ctx = new AudioContext();
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
  }

  playClick(pitch = 520): void {
    if (this.muted || !this.ctx) return;
    this.tone(pitch, pitch * 0.75, 0.055, 'triangle', 0.06);
  }

  playOrder(): void {
    if (this.muted || !this.ctx) return;
    this.tone(360, 540, 0.075, 'sine', 0.07);
  }

  playEvent(
    ev: SimEvent,
    visibleToPlayer: boolean,
    isAlliedToLocal: (team: TeamId) => boolean = (t) => t === 0,
    localPlayerId: TeamId = 0
  ): void {
    if (this.muted || !this.ctx) return;
    const now = this.ctx.currentTime;

    switch (ev.type) {
      case 'weapon_fire': {
        if (!visibleToPlayer) return;
        if (ev.isRedLaser) {
          if (now - this.lastShotTime < 0.06) return;
          this.lastShotTime = now;
          this.tone(960, 410, 0.15, 'sawtooth', 0.065);
          this.tone(1520, 720, 0.09, 'sine', 0.042);
          return;
        }
        if (ev.isMachineGun) {
          if (now - this.lastMgTime < 0.065) return;
          this.lastMgTime = now;
          // Rapid heavy MG percussive "rat-a-tat" burst (low punch + crisp metallic bolt click!)
          this.tone(195, 68, 0.042, 'sawtooth', 0.058);
          this.tone(1080, 390, 0.024, 'square', 0.032);
          return;
        }
        if (now - this.lastShotTime < 0.07) return;
        this.lastShotTime = now;
        if (ev.damageType === 'seismic' || ev.damageType === 'explosive') {
          this.tone(135, 42, 0.24, 'sawtooth', 0.11);
        } else if (ev.damageType === 'flame') {
          this.tone(320, 110, 0.18, 'sawtooth', 0.07);
        } else if (ev.damageType === 'chemical' || ev.damageType === 'corrosive') {
          this.tone(420, 180, 0.12, 'sawtooth', 0.06);
        } else {
          this.tone(240, 95, 0.06, 'square', 0.045);
        }
        break;
      }
      case 'ricochet': {
        if (!visibleToPlayer || now - this.lastRicochetTime < 0.15) return;
        this.lastRicochetTime = now;
        this.tone(1780, 920, 0.09, 'sine', 0.055);
        break;
      }
      case 'execution': {
        this.tone(820, 140, 0.14, 'sawtooth', 0.15);
        this.tone(220, 293, 0.45, 'triangle', 0.11, 0.08);
        this.tone(330, 440, 0.45, 'sawtooth', 0.07, 0.1);
        break;
      }
      case 'drill_emerge':
      case 'tunnel_opened': {
        this.tone(110, 48, 0.42, 'sawtooth', 0.14);
        this.tone(72, 36, 0.5, 'square', 0.09, 0.05);
        break;
      }
      case 'tunnel_warning': {
        this.tone(90, 62, 0.35, 'triangle', 0.1);
        break;
      }
      case 'gas_deployed': {
        if (!visibleToPlayer && !isAlliedToLocal(ev.team)) return;
        this.tone(620, 260, 0.35, 'sine', 0.08);
        break;
      }
      case 'phosphorus_warning': {
        // Urgent incoming shell whistle siren!
        this.tone(920, 380, 0.55, 'sine', 0.12);
        this.tone(860, 340, 0.55, 'sine', 0.1, 0.55);
        break;
      }
      case 'phosphorus_strike': {
        this.tone(95, 28, 0.72, 'sawtooth', 0.18);
        this.tone(180, 45, 0.55, 'square', 0.11, 0.05);
        break;
      }
      case 'kamikaze_blast': {
        if (!visibleToPlayer && !isAlliedToLocal(ev.team)) return;
        this.tone(120, 32, 0.52, 'sawtooth', 0.16);
        this.tone(240, 58, 0.36, 'square', 0.1, 0.03);
        this.tone(72, 24, 0.65, 'triangle', 0.14);
        break;
      }
      case 'building_completed': {
        if (ev.team === localPlayerId) {
          this.tone(392, 523, 0.18, 'triangle', 0.1);
          this.tone(523, 659, 0.22, 'triangle', 0.1, 0.12);
        }
        break;
      }
      case 'upgrade_completed': {
        if (ev.team === localPlayerId) {
          this.tone(440, 587, 0.15, 'triangle', 0.1);
          this.tone(587, 880, 0.26, 'triangle', 0.11, 0.12);
        }
        break;
      }
      case 'wire_cut': {
        if (!visibleToPlayer) return;
        this.tone(680, 420, 0.12, 'square', 0.06);
        break;
      }
      case 'seismic_pulse': {
        this.tone(160, 55, 0.45, 'sine', 0.13);
        break;
      }
      case 'squad_reinforced': {
        if (ev.team === localPlayerId) {
          this.tone(480, 720, 0.14, 'triangle', 0.08);
        }
        break;
      }
      case 'veterancy_up': {
        if (ev.team === localPlayerId) {
          this.tone(523, 659, 0.16, 'triangle', 0.11);
          this.tone(659, 784, 0.18, 'triangle', 0.11, 0.1);
          this.tone(784, 1046, 0.3, 'triangle', 0.12, 0.2);
        }
        break;
      }
      case 'point_captured': {
        if (isAlliedToLocal(ev.owner)) {
          this.tone(440, 660, 0.22, 'triangle', 0.1);
          this.tone(660, 880, 0.26, 'triangle', 0.09, 0.12);
        } else {
          this.tone(320, 210, 0.28, 'sawtooth', 0.09);
        }
        break;
      }
    }
  }

  private tone(
    startFreq: number,
    endFreq: number,
    duration: number,
    type: OscillatorType,
    gainVal: number,
    delay = 0
  ): void {
    if (!this.ctx) return;
    const t0 = this.ctx.currentTime + delay;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(startFreq, t0);
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), t0 + duration);

    gain.gain.setValueAtTime(0.001, t0);
    gain.gain.linearRampToValueAtTime(gainVal, t0 + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.001, t0 + duration);

    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(t0);
    osc.stop(t0 + duration + 0.02);
  }
}
