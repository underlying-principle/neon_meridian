/**
 * Tower lift.
 *
 * A kinematic platform moving between storeys. Kinematic bodies push dynamic ones
 * in Rapier, so a car resting on the platform is carried up by the solver alone —
 * but only while the platform accelerates upward. On the way down the car would
 * fall at g and separate, so while a car is aboard the lift also writes the
 * platform's vertical velocity onto it. That is the standard "moving platform"
 * carry: the collider does the physical work, the velocity write keeps contact.
 *
 * The platform is a real collider, so the car can also be dropped onto it from
 * above, or park on it and walk away with the lift somewhere else.
 */
import type RAPIER from '@dimforge/rapier3d-compat';
import { TOWER, floorY, platformBox, type TowerSpec } from './tower.ts';

const SPEED = 3.4; // m/s

export class Lift {
  readonly body: RAPIER.RigidBody;
  /** Storey the platform is at, or heading to. */
  private floor = 0;
  private target = 0;
  private y: number;
  private vy = 0;
  /** True while a car is riding it — exposed for the HUD prompt. */
  aboard = false;

  constructor(
    private rapier: typeof RAPIER,
    private world: RAPIER.World,
    readonly spec: TowerSpec,
  ) {
    const pb = platformBox(0);
    this.y = spec.baseY + pb.cy;
    const bd = rapier.RigidBodyDesc.kinematicPositionBased()
      .setTranslation(spec.x, this.y, spec.z);
    this.body = world.createRigidBody(bd);
    const cd = rapier.ColliderDesc.cuboid(pb.sx / 2, pb.sy / 2, pb.sz / 2)
      .setFriction(0.95)
      .setRestitution(0.0);
    world.createCollider(cd, this.body);
  }

  /** Top surface of the platform in world Y. */
  get topY(): number {
    return this.y + 0.19;
  }

  get floorIndex(): number {
    return this.floor;
  }

  get moving(): boolean {
    return this.target !== this.floor;
  }

  /** Send the platform one storey up (or down), clamped to the building. */
  request(delta: number): void {
    const next = Math.min(TOWER.floors - 1, Math.max(0, this.target + Math.sign(delta)));
    if (next !== this.target) this.target = next;
  }

  /** Nearest lift to a point, or null. */
  static nearest(lifts: Lift[], x: number, z: number, maxDist = 40): Lift | null {
    let best: Lift | null = null;
    let bd = maxDist * maxDist;
    for (const l of lifts) {
      const d = (l.spec.x - x) ** 2 + (l.spec.z - z) ** 2;
      if (d < bd) { bd = d; best = l; }
    }
    return best;
  }

  update(dt: number, vehicle: { body: RAPIER.RigidBody } | null): void {
    const targetY = this.spec.baseY + platformBox(this.target).cy;
    const dy = targetY - this.y;

    if (Math.abs(dy) < 0.005) {
      this.y = targetY;
      this.floor = this.target;
      this.vy = 0;
    } else {
      const step = Math.sign(dy) * Math.min(Math.abs(dy), SPEED * dt);
      this.y += step;
      this.vy = step / Math.max(1e-6, dt);
    }
    this.body.setNextKinematicTranslation({ x: this.spec.x, y: this.y, z: this.spec.z });

    // ---- Carry the car --------------------------------------------------
    this.aboard = false;
    if (!vehicle) return;
    const t = vehicle.body.translation();
    const half = (TOWER.shaft - 0.2) / 2 - 0.25;
    const inXZ = Math.abs(t.x - this.spec.x) < half && Math.abs(t.z - this.spec.z) < half;
    const inY = t.y > this.topY - 0.6 && t.y < this.topY + 2.2;
    if (inXZ && inY) {
      this.aboard = true;
      if (this.vy !== 0) {
        const lv = vehicle.body.linvel();
        vehicle.body.setLinvel({ x: lv.x, y: this.vy, z: lv.z }, true);
      }
    }
  }

  dispose(): void {
    this.world.removeRigidBody(this.body);
  }

  /** Platform centre Y for a storey, in world space. */
  static yFor(spec: TowerSpec, floor: number): number {
    return spec.baseY + floorY(floor);
  }

  voidRapier(): typeof RAPIER {
    return this.rapier;
  }
}
