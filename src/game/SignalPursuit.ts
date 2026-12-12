import * as THREE from 'three';
import type RAPIER from '@dimforge/rapier3d-compat';
import type { CityLayout } from '../world/layout.ts';
import type { Vehicle } from '../physics/vehicle/Vehicle.ts';
import { terrainY } from '../world/terrain.ts';
import { buildVehicleGeometry, makeTrafficMaterial, type TrafficKind } from './trafficMesh.ts';

export interface TechLevels { pulse: number; armor: number; capacitor: number }
export interface PursuitResult {
  success: boolean;
  title: string;
  value: string;
  subtitle: string;
  reward: number;
  unlocked: number;
  score: number;
}
export const CONTRACTS = [
  { name: 'DEAD AIR', relays: 3, hunters: 2, interceptors: 0, jammers: 0, time: 125, reward: 1400 },
  { name: 'GLASS CIRCUIT', relays: 4, hunters: 2, interceptors: 1, jammers: 0, time: 145, reward: 2100 },
  { name: 'GHOST FREQUENCY', relays: 4, hunters: 2, interceptors: 1, jammers: 1, time: 150, reward: 2900 },
  { name: 'HARBOR BLACKOUT', relays: 5, hunters: 3, interceptors: 2, jammers: 1, time: 165, reward: 3900 },
  { name: 'MERIDIAN ZERO', relays: 5, hunters: 3, interceptors: 2, jammers: 2, time: 180, reward: 5500 },
] as const;

type Role = 'hunter' | 'interceptor' | 'jammer' | 'warden';
type EnemyState = 'active' | 'stunned' | 'disabled';
interface Enemy {
  role: Role; state: EnemyState; mesh: THREE.Group; body: RAPIER.RigidBody;
  x: number; z: number; yaw: number; speed: number; health: number;
  stun: number; attack: number; telegraph: number; vulnerable: number;
  hitCooldown: number; axis: 'x' | 'z'; seed: number; core?: THREE.Mesh;
}
interface Telegraph { kind: 'emp' | 'lance'; time: number; duration: number; x: number; z: number; tx: number; tz: number; owner: Enemy }
interface Relay { x: number; z: number; group: THREE.Group; ring: THREE.Mesh; taken: boolean }

const clamp = THREE.MathUtils.clamp;
const angleDelta = (a: number, b: number) => Math.atan2(Math.sin(b - a), Math.cos(b - a));
const yawQuat = (yaw: number) => ({ x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) });
const nearestStreet = (v: number) => clamp(Math.round(v / 100) * 100, -600, 600);

const CSS = `
#signal-hud{position:fixed;inset:0;z-index:24;pointer-events:none;color:#eaf6ff;font-family:Consolas,ui-monospace,monospace;text-shadow:0 2px 12px #000;opacity:0;transition:opacity .25s}
#signal-hud.on{opacity:1}.sig-top{position:absolute;top:22px;left:50%;transform:translateX(-50%);width:min(460px,46vw);text-align:center}
.sig-contract{font-size:10px;letter-spacing:.32em;color:#8fefff}.sig-objective{margin-top:7px;font:600 14px 'Segoe UI',sans-serif;letter-spacing:.1em}.sig-track{height:3px;margin-top:9px;background:#182234;overflow:hidden}.sig-track i{display:block;height:100%;background:linear-gradient(90deg,#35e8ff,#ff3df0);transition:width .15s}
.sig-stats{position:absolute;left:26px;bottom:126px;width:250px;padding:13px 15px;background:linear-gradient(110deg,rgba(5,11,20,.86),rgba(8,16,26,.54));border-left:2px solid #35e8ff}
.sig-row{display:flex;justify-content:space-between;align-items:center;font-size:9px;letter-spacing:.15em;color:#8294b2;margin:6px 0}.sig-row b{color:#eef7ff;font-size:11px}.sig-meter{height:5px;background:#152033;margin:4px 0 10px}.sig-meter i{display:block;height:100%;background:#35e8ff;box-shadow:0 0 10px rgba(53,232,255,.5)}.sig-meter.integrity i{background:#ffad66}.sig-meter.pulse i{background:linear-gradient(90deg,#8a5cff,#ff3df0)}
.sig-prompt{margin-top:9px;color:#ff9be7;font-size:10px;letter-spacing:.12em;min-height:14px}.sig-boss{position:absolute;top:105px;left:50%;transform:translateX(-50%);width:min(520px,64vw);text-align:center;display:none}.sig-boss.on{display:block}.sig-boss-name{font-size:11px;letter-spacing:.35em;color:#ff9b83}.sig-boss .sig-track{height:7px;border:1px solid rgba(255,120,90,.25)}.sig-boss .sig-track i{background:linear-gradient(90deg,#ff3d67,#ffb020)}
.sig-warning{position:absolute;left:50%;top:33%;transform:translateX(-50%);padding:9px 17px;color:#ffbf83;border:1px solid rgba(255,130,70,.55);background:rgba(35,5,8,.75);font-size:12px;letter-spacing:.22em;opacity:0}.sig-warning.on{animation:sigwarn .5s infinite alternate}@keyframes sigwarn{to{opacity:1;box-shadow:0 0 28px rgba(255,70,40,.25)}}
.sig-jam{position:absolute;inset:0;box-shadow:inset 0 0 100px rgba(150,40,255,.0);transition:box-shadow .2s}.sig-jam.on{box-shadow:inset 0 0 100px rgba(150,40,255,.25)}
@media(max-width:700px){.sig-stats{left:12px;bottom:108px;width:205px}.sig-top{top:12px;width:54vw}.sig-objective{font-size:11px}.sig-boss{top:84px}}
`;

export class SignalPursuit {
  private enemies: Enemy[] = [];
  private relays: Relay[] = [];
  private telegraphs: Telegraph[] = [];
  private active = false;
  private level = 0;
  private relayIndex = 0;
  private timeLeft = 0;
  private integrity = 100;
  private charge = 35;
  private score = 0;
  private combo = 1;
  private pulseQueued = false;
  private jammed = false;
  private bossPhase = 0;
  private uiClock = 0;
  private elapsed = 0;
  private finished = false;
  private lastPlayerX = 0;
  private lastPlayerZ = 0;
  private lastSpeed = 0;
  private playerVel = { x: 0, z: 0 };
  private tech: TechLevels = { pulse: 0, armor: 0, capacitor: 0 };
  private root: HTMLDivElement;
  private group = new THREE.Group();
  private bodyMaterial: THREE.MeshStandardMaterial;
  private darkMaterial = new THREE.MeshStandardMaterial({ color: 0x10141b, metalness: 0.72, roughness: 0.32 });
  private armorMaterial = new THREE.MeshStandardMaterial({ color: 0x353b46, metalness: 0.9, roughness: 0.24 });
  private redLight = new THREE.MeshStandardMaterial({ color: 0x4a0508, emissive: 0xff182e, emissiveIntensity: 1.5, roughness: 0.28 });
  private blueLight = new THREE.MeshStandardMaterial({ color: 0x061d3d, emissive: 0x168cff, emissiveIntensity: 1.4, roughness: 0.25 });
  private beaconMaterial = new THREE.MeshStandardMaterial({ color: 0x092631, emissive: 0x35e8ff, emissiveIntensity: 1.25, metalness: 0.55, roughness: 0.24 });
  private warningMaterial = new THREE.MeshBasicMaterial({ color: 0xff6a32, transparent: true, opacity: 0.34, depthWrite: false, side: THREE.DoubleSide });
  private empMaterial = new THREE.MeshBasicMaterial({ color: 0xff355f, transparent: true, opacity: 0.26, depthWrite: false, side: THREE.DoubleSide });
  private empRing = new THREE.Mesh(new THREE.RingGeometry(0.91, 1, 64), this.empMaterial);
  private lance = new THREE.Mesh(new THREE.BoxGeometry(1, 0.05, 1), this.warningMaterial);
  private relayGroup = new THREE.Group();
  private ui!: {
    objective: HTMLElement; progress: HTMLElement; timer: HTMLElement; integrity: HTMLElement;
    integrityBar: HTMLElement; charge: HTMLElement; chargeBar: HTMLElement; prompt: HTMLElement;
    boss: HTMLElement; bossBar: HTMLElement; bossName: HTMLElement; warning: HTMLElement; jam: HTMLElement; score: HTMLElement;
  };

  constructor(
    private scene: THREE.Scene,
    private layout: CityLayout,
    private physics: typeof RAPIER,
    private world: RAPIER.World,
    envMap: THREE.Texture | null,
    private toast: (message: string, gold?: boolean) => void,
    private complete: (result: PursuitResult) => void,
  ) {
    this.bodyMaterial = makeTrafficMaterial(envMap);
    this.scene.add(this.group, this.relayGroup);
    this.empRing.rotation.x = -Math.PI / 2;
    this.empRing.visible = false;
    this.lance.visible = false;
    this.scene.add(this.empRing, this.lance);
    const style = document.createElement('style');
    style.textContent = CSS;
    document.head.appendChild(style);
    this.root = document.createElement('div');
    this.root.id = 'signal-hud';
    this.root.innerHTML = `
      <div class="sig-jam" data-jam></div>
      <div class="sig-top"><div class="sig-contract" data-contract>SIGNAL RUN</div><div class="sig-objective" data-objective></div><div class="sig-track"><i data-progress></i></div></div>
      <div class="sig-boss" data-boss><div class="sig-boss-name" data-boss-name>MERIDIAN WARDEN</div><div class="sig-track"><i data-boss-bar></i></div></div>
      <div class="sig-warning" data-warning>EMP CHARGING — MOVE</div>
      <div class="sig-stats">
        <div class="sig-row"><span>UPLOAD WINDOW</span><b data-timer>0:00</b></div>
        <div class="sig-row"><span>SIGNAL SCORE</span><b data-score>0</b></div>
        <div class="sig-row"><span>CHASSIS INTEGRITY</span><b data-integrity>100%</b></div><div class="sig-meter integrity"><i data-integrity-bar></i></div>
        <div class="sig-row"><span>DISRUPTOR CHARGE</span><b data-charge>35%</b></div><div class="sig-meter pulse"><i data-charge-bar></i></div>
        <div class="sig-prompt" data-prompt>DRIFT + NEAR MISS TO CHARGE</div>
      </div>`;
    document.body.appendChild(this.root);
    const q = (s: string) => this.root.querySelector(s) as HTMLElement;
    this.ui = {
      objective: q('[data-objective]'), progress: q('[data-progress]'), timer: q('[data-timer]'),
      integrity: q('[data-integrity]'), integrityBar: q('[data-integrity-bar]'), charge: q('[data-charge]'),
      chargeBar: q('[data-charge-bar]'), prompt: q('[data-prompt]'), boss: q('[data-boss]'),
      bossBar: q('[data-boss-bar]'), bossName: q('[data-boss-name]'), warning: q('[data-warning]'),
      jam: q('[data-jam]'), score: q('[data-score]'),
    };
  }

  start(level: number, tech: TechLevels): void {
    this.stop();
    this.tech = tech;
    this.active = true;
    this.finished = false;
    this.level = clamp(Math.floor(level), 0, CONTRACTS.length - 1);
    const contract = CONTRACTS[this.level]!;
    this.timeLeft = contract.time;
    this.integrity = 100;
    this.charge = 35 + tech.capacitor * 10;
    this.score = 0;
    this.combo = 1;
    this.relayIndex = 0;
    this.bossPhase = 0;
    this.elapsed = 0;
    this.root.classList.add('on');
    (this.root.querySelector('[data-contract]') as HTMLElement).textContent = `CONTRACT 0${this.level + 1} // ${contract.name}`;
    const spawn = this.layout.spawn;
    this.lastPlayerX = spawn.x;
    this.lastPlayerZ = spawn.z;
    const points: [number, number][] = [[0, -200], [300, 0], [100, 300], [-300, 200], [-400, -200], [300, -400]];
    for (let i = 0; i < contract.relays; i++) {
      const p = points[(i + this.level) % points.length]!;
      this.createRelay(p[0], p[1], i);
    }
    let serial = 0;
    for (let i = 0; i < contract.hunters; i++) this.spawnEnemy('hunter', serial++);
    for (let i = 0; i < contract.interceptors; i++) this.spawnEnemy('interceptor', serial++);
    for (let i = 0; i < contract.jammers; i++) this.spawnEnemy('jammer', serial++);
    this.updateRelayVisibility();
    this.toast('UPLINKS ONLINE · Q / E FIRES DISRUPTOR', true);
    this.refreshUI();
  }

  stop(): void {
    this.active = false;
    this.pulseQueued = false;
    this.root?.classList.remove('on');
    for (const enemy of this.enemies) {
      this.world.removeRigidBody(enemy.body);
      this.group.remove(enemy.mesh);
    }
    this.enemies.length = 0;
    for (const relay of this.relays) this.relayGroup.remove(relay.group);
    this.relays.length = 0;
    this.telegraphs.length = 0;
    this.empRing.visible = false;
    this.lance.visible = false;
  }

  requestPulse(): void { this.pulseQueued = true; }
  get jammingActive(): boolean { return this.jammed; }

  private createRelay(x: number, z: number, index: number): void {
    const y = terrainY(x, z);
    const group = new THREE.Group();
    group.position.set(x, y + 0.06, z);
    const ring = new THREE.Mesh(new THREE.RingGeometry(8.4, 9.2, 64), this.beaconMaterial);
    ring.rotation.x = -Math.PI / 2;
    group.add(ring);
    for (const side of [-1, 1]) {
      const foot = new THREE.Mesh(new THREE.CylinderGeometry(0.48, 0.68, 0.35, 12), this.darkMaterial);
      foot.position.set(side * 8.8, 0.18, 0);
      const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.2, 5.6, 12), this.armorMaterial);
      mast.position.set(side * 8.8, 3, 0);
      const crown = new THREE.Mesh(new THREE.TorusGeometry(0.42, 0.09, 8, 20), this.beaconMaterial);
      crown.position.set(side * 8.8, 5.7, 0);
      crown.rotation.x = Math.PI / 2;
      group.add(foot, mast, crown);
    }
    const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 17.6, 8), this.beaconMaterial);
    beam.rotation.z = Math.PI / 2;
    beam.position.y = 5.7;
    group.add(beam);
    group.visible = index === 0;
    this.relayGroup.add(group);
    this.relays.push({ x, z, group, ring, taken: false });
  }

  private spawnEnemy(role: Role, serial: number): Enemy {
    const kind: TrafficKind = role === 'warden' ? 'truck' : role === 'interceptor' ? 'hatch' : role === 'jammer' ? 'van' : 'sedan';
    const mesh = new THREE.Group();
    const bodyMesh = new THREE.Mesh(buildVehicleGeometry(kind, role === 'warden' ? 28 : 20), this.bodyMaterial);
    bodyMesh.castShadow = role === 'warden';
    bodyMesh.receiveShadow = true;
    mesh.add(bodyMesh);
    const trim = new THREE.Mesh(new THREE.BoxGeometry(role === 'warden' ? 2.8 : 2.05, 0.14, 0.18), this.armorMaterial);
    trim.position.set(0, role === 'warden' ? 1.1 : 0.58, role === 'warden' ? 3.35 : 2.34);
    mesh.add(trim);
    const bar = new THREE.Mesh(new THREE.BoxGeometry(role === 'warden' ? 1.5 : 0.92, 0.09, 0.22), this.darkMaterial);
    bar.position.set(0, role === 'warden' ? 3.28 : role === 'jammer' ? 2.38 : 1.58, 0.2);
    const red = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.075, 0.18), this.redLight);
    const blue = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.075, 0.18), this.blueLight);
    red.position.x = -0.28; blue.position.x = 0.28;
    bar.add(red, blue);
    mesh.add(bar);
    if (role === 'jammer') {
      const antenna = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.04, 1.6, 8), this.armorMaterial);
      antenna.position.set(0, 3.05, -0.6);
      const dish = new THREE.Mesh(new THREE.TorusGeometry(0.36, 0.045, 8, 24), this.redLight);
      dish.position.set(0, 3.65, -0.6);
      dish.rotation.x = Math.PI / 2;
      mesh.add(antenna, dish);
    }
    let core: THREE.Mesh | undefined;
    if (role === 'warden') {
      const cage = new THREE.Mesh(new THREE.TorusGeometry(1.22, 0.11, 10, 36), this.armorMaterial);
      cage.rotation.x = Math.PI / 2;
      cage.position.set(0, 3.38, -1.1);
      core = new THREE.Mesh(new THREE.IcosahedronGeometry(0.48, 2), this.redLight.clone());
      core.position.set(0, 3.38, -1.1);
      mesh.add(cage, core);
    }
    const angle = (serial * 2.399 + this.level) % (Math.PI * 2);
    const distance = role === 'warden' ? 48 : 55 + serial * 9;
    const x = nearestStreet(this.lastPlayerX + Math.cos(angle) * distance);
    const z = nearestStreet(this.lastPlayerZ + Math.sin(angle) * distance);
    const y = terrainY(x, z);
    mesh.position.set(x, y + 0.02, z);
    this.group.add(mesh);
    const body = this.world.createRigidBody(this.physics.RigidBodyDesc.kinematicPositionBased().setTranslation(x, y + (role === 'warden' ? 1.6 : 0.74), z));
    this.world.createCollider(this.physics.ColliderDesc.cuboid(role === 'warden' ? 1.25 : 0.94, role === 'warden' ? 1.58 : 0.72, role === 'warden' ? 3.2 : 2.24).setFriction(0.35).setRestitution(0.18), body);
    const enemy: Enemy = {
      role, state: 'active', mesh, body, x, z, yaw: Math.atan2(this.lastPlayerX - x, this.lastPlayerZ - z),
      speed: 0, health: role === 'warden' ? 100 : role === 'interceptor' ? 2 : 1,
      stun: 0, attack: 2.5 + serial * 0.6, telegraph: 0, vulnerable: 0, hitCooldown: 0,
      axis: Math.abs(Math.cos(angle)) > 0.5 ? 'x' : 'z', seed: serial * 1.71 + 0.4, core,
    };
    this.enemies.push(enemy);
    return enemy;
  }

  update(dt: number, player: THREE.Vector3, vehicle: Vehicle): void {
    if (!this.active || this.finished) return;
    this.elapsed += dt;
    const playerVelocity = vehicle.body.linvel();
    this.playerVel.x = playerVelocity.x;
    this.playerVel.z = playerVelocity.z;
    this.lastPlayerX = player.x;
    this.lastPlayerZ = player.z;
    this.lastSpeed = vehicle.telemetry.speedKmh;
    this.timeLeft -= dt;
    this.jammed = false;
    let nearest = 999;
    for (const enemy of this.enemies) {
      if (enemy.state === 'disabled') continue;
      const distance = Math.hypot(enemy.x - player.x, enemy.z - player.z);
      nearest = Math.min(nearest, distance);
      if (enemy.role === 'jammer' && enemy.state === 'active' && distance < 24) {
        this.jammed = true;
        this.charge = Math.max(0, this.charge - dt * 4.5);
      }
    }
    if (this.jammed) vehicle.input.nitro = 0;
    if (vehicle.telemetry.drifting && vehicle.telemetry.speedKmh > 35) {
      this.charge = Math.min(100, this.charge + dt * (6.5 + this.tech.capacitor * 1.5));
      this.score += dt * 35 * this.combo;
    }
    if (nearest < 6.5 && nearest > 2.6 && vehicle.telemetry.speedKmh > 55) {
      this.charge = Math.min(100, this.charge + dt * 17);
      this.score += dt * 70 * this.combo;
      this.ui.prompt.textContent = `NEAR MISS · CHAIN x${this.combo.toFixed(1)}`;
      this.combo = Math.min(4, this.combo + dt * 0.18);
    } else {
      this.combo = Math.max(1, this.combo - dt * 0.12);
    }
    if (this.pulseQueued) {
      this.pulseQueued = false;
      this.firePulse(player);
    }
    for (const enemy of this.enemies) this.updateEnemy(enemy, dt, player, vehicle);
    this.updateTelegraphs(dt, player, vehicle);
    this.updateRelays(dt, player);
    if (this.timeLeft <= 0) this.finish(false, 'SIGNAL LOST', 'UPLOAD WINDOW EXPIRED');
    if (this.integrity <= 0) this.finish(false, 'CHASSIS CRITICAL', 'THE WARDENS CLOSED THE NET');
    this.uiClock += dt;
    if (this.uiClock > 0.08) { this.uiClock = 0; this.refreshUI(); }
  }

  private navigationTarget(enemy: Enemy, player: THREE.Vector3, role: Role): { x: number; z: number } {
    let tx = player.x;
    let tz = player.z;
    if (role === 'interceptor') {
      const lead = clamp(Math.hypot(player.x - enemy.x, player.z - enemy.z) / 24, 0.4, 2.3);
      tx += this.playerVel.x * lead;
      tz += this.playerVel.z * lead;
    } else if (role === 'jammer') {
      const d = Math.max(1, Math.hypot(player.x - enemy.x, player.z - enemy.z));
      tx = player.x + (enemy.x - player.x) / d * 15;
      tz = player.z + (enemy.z - player.z) / d * 15;
    }
    const dx = tx - enemy.x;
    const dz = tz - enemy.z;
    if (Math.abs(dx) < 13 || Math.abs(dz) < 13) return { x: tx, z: tz };
    if (enemy.axis === 'x') {
      if (Math.abs(dx) > 8) return { x: tx, z: nearestStreet(enemy.z) };
      enemy.axis = 'z';
      return { x: nearestStreet(tx), z: tz };
    }
    if (Math.abs(dz) > 8) return { x: nearestStreet(enemy.x), z: tz };
    enemy.axis = 'x';
    return { x: tx, z: nearestStreet(tz) };
  }

  private updateEnemy(enemy: Enemy, dt: number, player: THREE.Vector3, vehicle: Vehicle): void {
    enemy.hitCooldown = Math.max(0, enemy.hitCooldown - dt);
    if (enemy.state === 'disabled') return;
    if (enemy.stun > 0) {
      enemy.stun -= dt;
      enemy.state = 'stunned';
      enemy.speed = Math.max(0, enemy.speed - dt * 18);
      if (enemy.stun <= 0) enemy.state = 'active';
    } else if (enemy.state === 'stunned') enemy.state = 'active';
    enemy.vulnerable = Math.max(0, enemy.vulnerable - dt);
    if (enemy.core) {
      const mat = enemy.core.material as THREE.MeshStandardMaterial;
      mat.emissive.setHex(enemy.vulnerable > 0 ? 0x35e8ff : 0xff182e);
      enemy.core.rotation.y += dt * (enemy.vulnerable > 0 ? 4 : 1.2);
    }
    if (enemy.state === 'active') {
      const target = this.navigationTarget(enemy, player, enemy.role);
      const desiredYaw = Math.atan2(target.x - enemy.x, target.z - enemy.z);
      const turn = clamp(angleDelta(enemy.yaw, desiredYaw), -dt * 2.25, dt * 2.25);
      enemy.yaw += turn;
      const distance = Math.hypot(player.x - enemy.x, player.z - enemy.z);
      let topSpeed = enemy.role === 'interceptor' ? 29 : enemy.role === 'hunter' ? 25 : enemy.role === 'jammer' ? 21 : 27;
      topSpeed += this.level * 0.7;
      if (enemy.role === 'warden' && enemy.health < 34) topSpeed = 34;
      if (enemy.role === 'jammer' && distance < 12) topSpeed = 8;
      const alignment = Math.max(0.25, Math.cos(angleDelta(enemy.yaw, desiredYaw)));
      enemy.speed += (topSpeed * alignment - enemy.speed) * Math.min(1, dt * 1.8);
      enemy.x += Math.sin(enemy.yaw) * enemy.speed * dt;
      enemy.z += Math.cos(enemy.yaw) * enemy.speed * dt;
      enemy.x = clamp(enemy.x, -680, 680);
      enemy.z = clamp(enemy.z, -680, 680);
    }
    if (distanceToPlayer(enemy, player) > 240) this.respawnEnemy(enemy, player);
    const ground = terrainY(enemy.x, enemy.z);
    enemy.mesh.position.set(enemy.x, ground + 0.02, enemy.z);
    enemy.mesh.rotation.y = enemy.yaw;
    enemy.body.setNextKinematicTranslation({ x: enemy.x, y: ground + (enemy.role === 'warden' ? 1.6 : 0.74), z: enemy.z });
    enemy.body.setNextKinematicRotation(yawQuat(enemy.yaw));
    const distance = distanceToPlayer(enemy, player);
    if (distance < (enemy.role === 'warden' ? 4.1 : 2.8) && enemy.hitCooldown <= 0 && enemy.state === 'active') {
      enemy.hitCooldown = 1.1;
      const damage = (enemy.role === 'warden' ? 18 : 9) * (1 - this.tech.armor * 0.12);
      this.damage(damage, 'RAM IMPACT');
      const lv = vehicle.body.linvel();
      vehicle.body.setLinvel({ x: lv.x * 0.82, y: lv.y, z: lv.z * 0.82 }, true);
      this.score = Math.max(0, this.score - 150);
      this.combo = 1;
    }
    if (enemy.role === 'warden' && enemy.state === 'active') this.updateBossAttack(enemy, dt, player);
  }

  private updateBossAttack(enemy: Enemy, dt: number, player: THREE.Vector3): void {
    enemy.attack -= dt;
    if (enemy.attack > 0 || enemy.vulnerable > 0 || this.telegraphs.some((t) => t.owner === enemy)) return;
    const enraged = enemy.health < 34;
    const kind = enemy.health < 67 && (Math.floor(this.elapsed + enemy.seed) % 2 === 0) ? 'lance' : 'emp';
    const duration = enraged ? 1.15 : 1.65;
    this.telegraphs.push({ kind, time: 0, duration, x: player.x, z: player.z, tx: player.x, tz: player.z, owner: enemy });
    enemy.attack = enraged ? 3.6 : 5.4;
    this.ui.warning.textContent = kind === 'emp' ? 'EMP LOCK — CLEAR THE MARKED ZONE' : 'LANCE LOCK — BREAK THE LINE';
    this.ui.warning.classList.add('on');
  }

  private updateTelegraphs(dt: number, player: THREE.Vector3, vehicle: Vehicle): void {
    this.empRing.visible = false;
    this.lance.visible = false;
    let warning = false;
    for (let i = this.telegraphs.length - 1; i >= 0; i--) {
      const attack = this.telegraphs[i]!;
      attack.time += dt;
      warning = true;
      const f = attack.time / attack.duration;
      if (attack.kind === 'emp') {
        this.empRing.visible = true;
        this.empRing.position.set(attack.x, terrainY(attack.x, attack.z) + 0.12, attack.z);
        this.empRing.scale.setScalar(12 * (0.65 + f * 0.35));
        this.empMaterial.opacity = 0.18 + f * 0.35;
      } else {
        const dx = attack.tx - attack.owner.x;
        const dz = attack.tz - attack.owner.z;
        const length = Math.max(20, Math.hypot(dx, dz) + 35);
        const yaw = Math.atan2(dx, dz);
        const cx = attack.owner.x + Math.sin(yaw) * length * 0.5;
        const cz = attack.owner.z + Math.cos(yaw) * length * 0.5;
        this.lance.visible = true;
        this.lance.position.set(cx, terrainY(cx, cz) + 0.16, cz);
        this.lance.rotation.y = yaw;
        this.lance.scale.set(5.5, 1, length);
        this.warningMaterial.opacity = 0.16 + f * 0.38;
      }
      if (attack.time < attack.duration) continue;
      let hit = false;
      if (attack.kind === 'emp') hit = Math.hypot(player.x - attack.x, player.z - attack.z) < 12;
      else {
        const ax = attack.owner.x, az = attack.owner.z;
        const dx = attack.tx - ax, dz = attack.tz - az;
        const len2 = Math.max(1, dx * dx + dz * dz);
        const t = clamp(((player.x - ax) * dx + (player.z - az) * dz) / len2, 0, 1.7);
        hit = Math.hypot(player.x - (ax + dx * t), player.z - (az + dz * t)) < 3.4;
      }
      if (hit) {
        this.damage((attack.kind === 'emp' ? 22 : 28) * (1 - this.tech.armor * 0.12), attack.kind === 'emp' ? 'EMP OVERLOAD' : 'LANCE STRIKE');
        this.charge = Math.max(0, this.charge - 28);
        const lv = vehicle.body.linvel();
        vehicle.body.setLinvel({ x: lv.x * 0.55, y: lv.y, z: lv.z * 0.55 }, true);
      } else {
        this.score += 500 * this.combo;
        this.charge = Math.min(100, this.charge + 22);
        this.toast('ATTACK EVADED · CORE EXPOSED', true);
      }
      attack.owner.vulnerable = attack.owner.health < 34 ? 2.3 : 3.2;
      this.telegraphs.splice(i, 1);
    }
    if (!warning) this.ui.warning.classList.remove('on');
  }

  private firePulse(player: THREE.Vector3): void {
    const cost = Math.max(24, 38 - this.tech.pulse * 4);
    if (this.charge < cost) {
      this.toast(`DISRUPTOR NEEDS ${Math.ceil(cost - this.charge)}% CHARGE`);
      return;
    }
    this.charge -= cost;
    const radius = 19 + this.tech.pulse * 3;
    let hits = 0;
    for (const enemy of this.enemies) {
      if (enemy.state === 'disabled' || distanceToPlayer(enemy, player) > radius) continue;
      hits++;
      if (enemy.role === 'warden') {
        if (enemy.vulnerable > 0) {
          enemy.health = Math.max(0, enemy.health - 34);
          enemy.vulnerable = 0;
          this.score += 1800;
          this.toast(enemy.health > 0 ? `WARDEN CORE ${Math.ceil(enemy.health)}% · PHASE ${enemy.health < 34 ? 3 : enemy.health < 67 ? 2 : 1}` : 'WARDEN CORE COLLAPSED', true);
          if (enemy.health <= 0) this.disableEnemy(enemy);
        } else {
          enemy.stun = 0.5;
          this.toast('ARMOR DEFLECTED · WAIT FOR CYAN CORE');
        }
      } else {
        enemy.health--;
        enemy.stun = 2.8 + this.tech.pulse * 0.35;
        enemy.state = 'stunned';
        this.score += 400 * this.combo;
        if (enemy.health <= 0) this.disableEnemy(enemy);
      }
    }
    this.spawnPulseVisual(player, radius);
    if (hits === 0) this.toast('DISRUPTOR FIRED · NO TARGETS IN RANGE');
  }

  private spawnPulseVisual(player: THREE.Vector3, radius: number): void {
    const material = new THREE.MeshBasicMaterial({ color: 0x62ddff, transparent: true, opacity: 0.58, side: THREE.DoubleSide, depthWrite: false });
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.88, 1, 64), material);
    ring.rotation.x = -Math.PI / 2;
    ring.position.set(player.x, terrainY(player.x, player.z) + 0.2, player.z);
    this.scene.add(ring);
    const started = this.elapsed;
    const animate = () => {
      const f = (this.elapsed - started) / 0.45;
      if (f >= 1 || !this.active) { this.scene.remove(ring); ring.geometry.dispose(); material.dispose(); return; }
      ring.scale.setScalar(radius * f);
      material.opacity = 0.58 * (1 - f);
      requestAnimationFrame(animate);
    };
    requestAnimationFrame(animate);
  }

  private disableEnemy(enemy: Enemy): void {
    enemy.state = 'disabled';
    enemy.mesh.visible = false;
    enemy.body.setEnabled(false);
    if (enemy.role === 'warden') {
      this.score += Math.round(this.timeLeft * 30 + this.integrity * 25);
      this.finish(true, 'MERIDIAN UNLOCKED', 'WARDEN DISABLED · SIGNAL BROADCAST COMPLETE');
    } else {
      this.toast(`${enemy.role.toUpperCase()} DISABLED · +400`, true);
    }
  }

  private respawnEnemy(enemy: Enemy, player: THREE.Vector3): void {
    const a = this.elapsed * 0.17 + enemy.seed;
    enemy.x = nearestStreet(player.x + Math.cos(a) * 100);
    enemy.z = nearestStreet(player.z + Math.sin(a) * 100);
    enemy.speed = 8;
  }

  private updateRelays(dt: number, player: THREE.Vector3): void {
    const relay = this.relays[this.relayIndex];
    if (!relay) {
      if (this.bossPhase === 0) {
        this.bossPhase = 1;
        this.spawnEnemy('warden', 20);
        this.ui.boss.classList.add('on');
        this.toast('ALL UPLINKS LINKED · WARDEN INTERCEPT INBOUND', true);
      }
      return;
    }
    relay.ring.rotation.z += dt * 0.35;
    const distance = Math.hypot(player.x - relay.x, player.z - relay.z);
    if (distance < 9.2 && this.lastSpeed > 28) {
      relay.taken = true;
      relay.group.visible = false;
      this.relayIndex++;
      this.score += 750 * this.combo;
      this.charge = Math.min(100, this.charge + 25);
      this.timeLeft += 8;
      this.toast(`UPLINK ${this.relayIndex}/${this.relays.length} · +8 SECONDS`, true);
      this.updateRelayVisibility();
    }
  }

  private updateRelayVisibility(): void {
    for (let i = 0; i < this.relays.length; i++) this.relays[i]!.group.visible = i === this.relayIndex;
  }

  private damage(amount: number, reason: string): void {
    this.integrity = Math.max(0, this.integrity - amount);
    this.toast(`${reason} · -${Math.round(amount)}% INTEGRITY`);
  }

  private refreshUI(): void {
    const boss = this.enemies.find((e) => e.role === 'warden' && e.state !== 'disabled');
    this.ui.objective.textContent = boss ? 'PULSE THE CYAN CORE AFTER ITS ATTACK' : `REACH UPLINK ${Math.min(this.relayIndex + 1, this.relays.length)} / ${this.relays.length} · KEEP SPEED > 28`;
    this.ui.progress.style.width = `${this.relayIndex / Math.max(1, this.relays.length) * 100}%`;
    this.ui.timer.textContent = `${Math.floor(Math.max(0, this.timeLeft) / 60)}:${String(Math.floor(Math.max(0, this.timeLeft) % 60)).padStart(2, '0')}`;
    this.ui.score.textContent = Math.round(this.score).toLocaleString();
    this.ui.integrity.textContent = `${Math.ceil(this.integrity)}%`;
    this.ui.integrityBar.style.width = `${this.integrity}%`;
    this.ui.charge.textContent = `${Math.floor(this.charge)}%`;
    this.ui.chargeBar.style.width = `${this.charge}%`;
    this.ui.jam.classList.toggle('on', this.jammed);
    if (this.jammed) this.ui.prompt.textContent = 'JAMMED · NITRO + CHARGE SUPPRESSED';
    else if (boss) this.ui.prompt.textContent = boss.vulnerable > 0 ? 'CORE EXPOSED · Q / E DISRUPT NOW' : 'EVADE ORANGE TELEGRAPH · CREATE AN OPENING';
    else if (this.charge >= Math.max(24, 38 - this.tech.pulse * 4)) this.ui.prompt.textContent = 'Q / E · DISRUPTOR READY';
    else this.ui.prompt.textContent = 'DRIFT + NEAR MISS TO CHARGE';
    this.ui.boss.classList.toggle('on', !!boss);
    if (boss) {
      this.ui.bossBar.style.width = `${boss.health}%`;
      this.ui.bossName.textContent = `MERIDIAN WARDEN · PHASE ${boss.health < 34 ? 3 : boss.health < 67 ? 2 : 1}`;
    }
  }

  private finish(success: boolean, title: string, subtitle: string): void {
    if (this.finished) return;
    this.finished = true;
    const contract = CONTRACTS[this.level]!;
    const reward = success ? contract.reward + Math.round(this.score * 0.08) : Math.round(this.score * 0.025);
    this.complete({
      success, title, subtitle, reward, score: Math.round(this.score),
      value: success ? `${Math.round(this.score).toLocaleString()} PTS` : 'RUN TERMINATED',
      unlocked: success ? Math.min(CONTRACTS.length - 1, this.level + 1) : this.level,
    });
  }

  getMarkers(): { x: number; z: number; kind: 'finish' | 'checkpoint' }[] {
    if (!this.active) return [];
    const relay = this.relays[this.relayIndex];
    if (relay) return [{ x: relay.x, z: relay.z, kind: 'finish' }];
    const boss = this.enemies.find((e) => e.role === 'warden' && e.state !== 'disabled');
    return boss ? [{ x: boss.x, z: boss.z, kind: 'checkpoint' }] : [];
  }

  dispose(): void {
    this.stop();
    this.root.remove();
    this.scene.remove(this.group, this.relayGroup, this.empRing, this.lance);
    this.bodyMaterial.dispose();
    this.darkMaterial.dispose(); this.armorMaterial.dispose(); this.redLight.dispose(); this.blueLight.dispose();
    this.beaconMaterial.dispose(); this.warningMaterial.dispose(); this.empMaterial.dispose();
    this.empRing.geometry.dispose(); this.lance.geometry.dispose();
  }
}

function distanceToPlayer(enemy: Enemy, player: THREE.Vector3): number {
  return Math.hypot(enemy.x - player.x, enemy.z - player.z);
}
