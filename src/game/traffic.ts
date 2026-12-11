/**
 * Lightweight traffic. Cars follow the street graph, turn at intersections, obey
 * each road's lane layout and speed limit, and carry kinematic colliders so the
 * player can actually hit them.
 *
 * Rendering is one instanced mesh per vehicle class (sedan / hatch / van / truck),
 * so the whole fleet is four draw calls plus one for the light bars, regardless of
 * how many cars are on the road. Parked cars are not here at all — they are baked
 * into the chunk geometry (see buildChunk.addParkedCars).
 */
import * as THREE from 'three';
import type RAPIER from '@dimforge/rapier3d-compat';
import { Mulberry32 } from '../utils/rng.ts';
import type { CityLayout, Road } from '../world/layout.ts';
import { laneOffset } from '../world/layout.ts';
import { terrainY } from '../world/terrain.ts';
import { buildVehicleGeometry, makeTrafficMaterial, VEHICLES, type TrafficKind } from './trafficMesh.ts';

/** How far behind the player a car is teleported back into view. */
const RECYCLE_R = 170;

const FLEET: Record<TrafficKind, number> = { sedan: 16, hatch: 14, van: 7, truck: 4 };
const TOTAL = FLEET.sedan + FLEET.hatch + FLEET.van + FLEET.truck;

const BODY_COLORS = [
  0xd8dce4, 0xb9c0cc, 0x8a919e, 0x2b3140, 0x8c2233, 0x1d3a44, 0x4a4f5a,
  0x2d4433, 0x5a4433, 0x302a4a, 0xc9a227, 0x1a1e28, 0x6a2438, 0x35586a,
  0xe8e2d4, 0x3c3f47,
];

interface TCar {
  kind: TrafficKind;
  x: number; z: number; yaw: number;
  speed: number;
  axis: 'x' | 'z';
  coord: number;
  dir: 1 | -1;
  laneIdx: number;
  /** Signed lateral offset from the centreline, resolved from the lane. */
  lat: number;
  road: Road;
  body: RAPIER.RigidBody | null;
  brake: number;
}

/** Heading that makes the mesh (forward = +Z) point along the direction of travel. */
function yawFor(axis: 'x' | 'z', dir: 1 | -1): number {
  if (axis === 'z') return dir > 0 ? 0 : Math.PI;
  return dir > 0 ? Math.PI / 2 : -Math.PI / 2;
}

export class Traffic {
  private cars: TCar[] = [];
  private meshes = new Map<TrafficKind, THREE.InstancedMesh>();
  private lightMesh: THREE.InstancedMesh;
  private dummy = new THREE.Object3D();
  private tmpColor = new THREE.Color();
  private bodies: RAPIER.RigidBody[] = [];

  constructor(
    private layout: CityLayout,
    private scene: THREE.Scene,
    private RAPIER_NS: typeof RAPIER,
    private world: RAPIER.World,
    seed = 1234,
    private disabled = false,
    envMap: THREE.Texture | null = null,
  ) {
    const rng = new Mulberry32(seed);
    // One material for paint, glass, rubber and chrome: the ids baked into the
    // geometry are resolved per fragment in the shader.
    const mat = makeTrafficMaterial(envMap);

    for (const kind of Object.keys(FLEET) as TrafficKind[]) {
      const n = this.disabled ? 0 : FLEET[kind];
      const mesh = new THREE.InstancedMesh(buildVehicleGeometry(kind), mat, Math.max(1, n));
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.frustumCulled = false;
      mesh.name = `traffic_${kind}`;
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      this.meshes.set(kind, mesh);
      scene.add(mesh);
    }

    const lightGeo = new THREE.BoxGeometry(1.5, 0.085, 0.05);
    const lightMat = new THREE.MeshBasicMaterial({ toneMapped: false });
    this.lightMesh = new THREE.InstancedMesh(lightGeo, lightMat, Math.max(2, TOTAL * 2));
    this.lightMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.lightMesh.frustumCulled = false;
    this.lightMesh.name = 'traffic_lights';
    scene.add(this.lightMesh);

    // Larger roads get more traffic — a boulevard with one car on it reads as broken.
    const weights = this.layout.roads.map((r) => (
      r.klass === 'boulevard' ? 5 : r.klass === 'avenue' ? 3 : r.klass === 'street' ? 1 : 0.35
    ));
    const totalW = weights.reduce((a, b) => a + b, 0);

    let idx = 0;
    for (const kind of Object.keys(FLEET) as TrafficKind[]) {
      const count = this.disabled ? 0 : FLEET[kind];
      const mesh = this.meshes.get(kind)!;
      for (let i = 0; i < count; i++) {
        // Seed the fleet AROUND the player's spawn, not uniformly across a
        // 1400 m map. Scattering 41 cars over the whole city left the street the
        // player was actually on empty, which reads as traffic vanishing.
        const road = this.pickRoadNear(rng, weights, totalW, this.layout.spawn, 95);
        const dir: 1 | -1 = rng.nextBool() ? 1 : -1;
        const laneIdx = rng.nextInt(0, Math.max(0, road.lanes - 1));
        const lat = laneOffset(road, laneIdx);
        const base = road.axis === 'z' ? this.layout.spawn.z : this.layout.spawn.x;
        let along = base + (rng.nextBool() ? 1 : -1) * rng.nextRange(45, 175);
        // Keep the spawn clear so the player never starts inside a car.
        for (let g = 0; g < 30; g++) {
          const px = road.axis === 'z' ? road.coord : along;
          const pz = road.axis === 'z' ? along : road.coord;
          if (Math.hypot(px - this.layout.spawn.x, pz - this.layout.spawn.z) > 40) break;
          along = base + (rng.nextBool() ? 1 : -1) * rng.nextRange(45, 175);
        }
        const yaw = yawFor(road.axis, dir);
        // Right-hand side of travel: forward x up.
        const rx = -Math.cos(yaw), rz = Math.sin(yaw);
        const car: TCar = {
          kind,
          x: (road.axis === 'z' ? road.coord : along) + rx * lat,
          z: (road.axis === 'z' ? along : road.coord) + rz * lat,
          yaw,
          speed: VEHICLES[kind].speed[0] + rng.nextFloat() * (VEHICLES[kind].speed[1] - VEHICLES[kind].speed[0]),
          axis: road.axis, coord: road.coord, dir, laneIdx, lat, road,
          body: null, brake: 0,
        };
        this.cars.push(car);
        mesh.setColorAt(i, this.tmpColor.setHex(BODY_COLORS[idx % BODY_COLORS.length]!));
        idx++;

        const c = VEHICLES[kind].collider;
        const bd = this.RAPIER_NS.RigidBodyDesc.kinematicPositionBased()
          .setTranslation(car.x, terrainY(car.x, car.z) + c.hy, car.z)
          .setRotation(yawQuat(car.yaw));
        const body = world.createRigidBody(bd);
        const cd = this.RAPIER_NS.ColliderDesc.cuboid(c.hx, c.hy, c.hz)
          .setFriction(0.4)
          .setRestitution(0.25)
          .setDensity(1e-4);
        world.createCollider(cd, body);
        car.body = body;
        this.bodies.push(body);
      }
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
  }

  /**
   * Weighted road pick, restricted to roads whose centreline passes within
   * `radius` of `at`. Falls back to the global pick when nothing is close, so a
   * player who drives off the network still gets traffic somewhere.
   *
   * Accepts anything with `nextFloat` so both the seeded RNG and `Math.random`
   * can drive it.
   */
  private pickRoadNear(
    rng: { nextFloat(): number }, weights: number[] | null, totalW: number,
    at: { x: number; z: number }, radius: number,
  ): Road {
    const near: Road[] = [];
    for (const r of this.layout.roads) {
      const d = r.axis === 'z' ? Math.abs(at.x - r.coord) : Math.abs(at.z - r.coord);
      if (d < radius) near.push(r);
    }
    if (!near.length) {
      if (weights && totalW > 0) return this.pickRoad(rng as Mulberry32, weights, totalW);
      return this.layout.roads[Math.floor(rng.nextFloat() * this.layout.roads.length)]!;
    }
    return near[Math.floor(rng.nextFloat() * near.length)]!;
  }

  private pickRoad(rng: Mulberry32, weights: number[], totalW: number): Road {
    let r = rng.nextFloat() * totalW;
    for (let i = 0; i < this.layout.roads.length; i++) {
      r -= weights[i]!;
      if (r <= 0) return this.layout.roads[i]!;
    }
    return this.layout.roads[0]!;
  }

  update(dt: number, playerPos: THREE.Vector3): void {
    const d = this.dummy;
    const perKind = new Map<TrafficKind, number>();

    for (let i = 0; i < this.cars.length; i++) {
      const c = this.cars[i]!;

      // Recycle onto a road NEAR the player, 55-165 m ahead or behind.
      //
      // The old rule respawned at 460 m on a random road anywhere in the city.
      // With 41 cars over 1400 m that left ~2 cars within a 120 m radius of the
      // player: the street was empty and anything you did see drove off and
      // "vanished". Respawning on a nearby road at a distance that is still
      // outside the fog is what keeps traffic visible.
      const dist = Math.hypot(c.x - playerPos.x, c.z - playerPos.z);
      if (dist > RECYCLE_R) {
        const road = this.pickRoadNear({ nextFloat: Math.random }, null, 0, playerPos, 95);
        const along0 = (road.axis === 'z' ? playerPos.z : playerPos.x);
        const sign = Math.random() < 0.5 ? 1 : -1;
        const along = along0 + sign * (55 + Math.random() * 110);
        const dir: 1 | -1 = Math.random() < 0.5 ? 1 : -1;
        const laneIdx = Math.floor(Math.random() * road.lanes);
        const lat = laneOffset(road, laneIdx);
        const yaw = yawFor(road.axis, dir);
        const rx = -Math.cos(yaw), rz = Math.sin(yaw);
        c.axis = road.axis;
        c.coord = road.coord;
        c.road = road;
        c.laneIdx = laneIdx;
        c.lat = lat;
        c.dir = dir;
        c.yaw = yaw;
        c.x = (road.axis === 'z' ? road.coord : along) + rx * lat;
        c.z = (road.axis === 'z' ? along : road.coord) + rz * lat;
      }

      // Cruise, easing off near the player.
      const near = Math.hypot(c.x - playerPos.x, c.z - playerPos.z) < 16;
      c.brake += ((near ? 1 : 0) - c.brake) * Math.min(1, dt * 4);
      const cruise = Math.min(c.speed, c.road.limit);
      const v = cruise * (1 - c.brake * 0.7) * dt * c.dir;
      if (c.axis === 'z') c.z += v; else c.x += v;

      // Occasional turn at an intersection, snapped to the cross street's lanes.
      const along = c.axis === 'z' ? c.z : c.x;
      const nearNode = Math.abs((along + 700) % 100) < 1.6;
      if (nearNode && Math.random() < 0.18) {
        const cross = this.layout.roads.filter((r) => r.axis !== c.axis && Math.abs(r.coord - along) < 2.5);
        const target = cross[Math.floor(Math.random() * cross.length)];
        if (target) {
          const dir: 1 | -1 = Math.random() < 0.5 ? 1 : -1;
          const laneIdx = Math.floor(Math.random() * target.lanes);
          const lat = laneOffset(target, laneIdx);
          const yaw = yawFor(target.axis, dir);
          const rx = -Math.cos(yaw), rz = Math.sin(yaw);
          const snapped = Math.round(along / 100) * 100;
          c.axis = target.axis;
          c.coord = target.coord;
          c.road = target;
          c.laneIdx = laneIdx;
          c.lat = lat;
          c.dir = dir;
          c.yaw = yaw;
          if (c.axis === 'z') {
            c.x = c.coord + rx * lat;
            c.z = snapped;
          } else {
            c.z = c.coord + rz * lat;
            c.x = snapped;
          }
        }
      }

      if (c.x < -720 || c.x > 720 || c.z < -720 || c.z > 720) c.dir = (c.dir * -1) as 1 | -1;

      const gy = terrainY(c.x, c.z);
      const cIdx = perKind.get(c.kind) ?? 0;
      perKind.set(c.kind, cIdx + 1);
      d.position.set(c.x, gy + 0.02, c.z);
      d.rotation.set(0, c.yaw, 0);
      d.scale.setScalar(1);
      d.updateMatrix();
      this.meshes.get(c.kind)!.setMatrixAt(cIdx, d.matrix);

      // Light bars, at the vehicle's own length and height.
      const fwdX = Math.sin(c.yaw), fwdZ = Math.cos(c.yaw);
      const front = VEHICLES[c.kind].collider.hz - 0.12;
      const lampY = gy + VEHICLES[c.kind].wheelR + 0.36;

      d.position.set(c.x + fwdX * front, lampY, c.z + fwdZ * front);
      d.rotation.set(0, c.yaw, 0);
      d.updateMatrix();
      this.lightMesh.setMatrixAt(i * 2, d.matrix);
      this.tmpColor.setHex(0xfff2d0);
      this.lightMesh.setColorAt(i * 2, this.tmpColor);

      d.position.set(c.x - fwdX * front, lampY + 0.04, c.z - fwdZ * front);
      d.updateMatrix();
      this.lightMesh.setMatrixAt(i * 2 + 1, d.matrix);
      this.tmpColor.setHex(c.brake > 0.4 ? 0xff2a2a : 0x7a1414);
      this.lightMesh.setColorAt(i * 2 + 1, this.tmpColor);

      if (c.body) {
        const col = VEHICLES[c.kind].collider;
        c.body.setNextKinematicTranslation({ x: c.x, y: gy + col.hy, z: c.z });
        c.body.setNextKinematicRotation(yawQuat(c.yaw));
      }
    }

    for (const [, mesh] of this.meshes) mesh.instanceMatrix.needsUpdate = true;
    this.lightMesh.instanceMatrix.needsUpdate = true;
    if (this.lightMesh.instanceColor) this.lightMesh.instanceColor.needsUpdate = true;
  }

  dispose(): void {
    for (const b of this.bodies) this.world.removeRigidBody(b);
    for (const [, mesh] of this.meshes) {
      mesh.geometry.dispose();
      (mesh.material as THREE.Material).dispose();
      this.scene.remove(mesh);
    }
    this.lightMesh.geometry.dispose();
    (this.lightMesh.material as THREE.Material).dispose();
    this.scene.remove(this.lightMesh);
  }
}

function yawQuat(yaw: number): { x: number; y: number; z: number; w: number } {
  const h = yaw * 0.5;
  return { x: 0, y: Math.sin(h), z: 0, w: Math.cos(h) };
}
