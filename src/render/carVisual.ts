/**
 * Car presentation: mesh, headlights, brake lights, underglow, wheel animation.
 * Reads the interpolated physics pose; never touches the simulation.
 */
import * as THREE from 'three';
import type { Vehicle } from '../physics/vehicle/Vehicle.ts';
import { buildCarMesh, type CarLook, type CarMeshes, type CarShape } from '../vehicle/carMesh.ts';
import { buildModelledCar } from '../vehicle/carModelMesh.ts';
import type { CarModel } from '../vehicle/carModel.ts';
import { makeShaftTexture, makeRadialSprite } from './textures.ts';

export class CarVisual {
  readonly group: THREE.Group;
  private wheels: THREE.Group[] = [];
  private brakeMat: THREE.MeshStandardMaterial;
  private headMat: THREE.MeshStandardMaterial;
  private underglow: THREE.Mesh;
  private underglowLight: THREE.PointLight;
  private headlights: THREE.SpotLight[] = [];
  private beams: THREE.Mesh[] = [];
  private reverseMat: THREE.MeshStandardMaterial;
  private reverseLight: THREE.Mesh;
  private wheelSpin = [0, 0, 0, 0];
  private bodyGroup: THREE.Group;
  private shell: THREE.Mesh;
  private glassMesh: THREE.Mesh;
  /** Exterior pieces that go with the shell in the cockpit view (modelled car only). */
  private cockpitHidden: THREE.Object3D[] = [];
  /** Neon that shares the underglow's colour: the rim rings on a modelled car. */
  private accentMat: THREE.MeshBasicMaterial | null = null;
  /** True when this shape has a modelled cabin (used to fall back to hood cam). */
  readonly hasInterior: boolean;
  /** Driver eye point in body space, supplied by the mesh builder. */
  readonly cockpitEye: THREE.Vector3;
  /** Hood cam eye point in body space. */
  readonly hoodEye: THREE.Vector3;
  private interior: THREE.Group;
  /** The greenhouse's inner surface (modelled car); the lofted shell has none. */
  private cabin: THREE.Mesh | null;
  private wheelR = 0.345;
  private brakeGlow = 2.2;

  /**
   * With a model, the car is the Blender-built one; without, the lofted shell
   * generated from the same profile.
   */
  constructor(scene: THREE.Scene, shape: CarShape, look: CarLook, model: CarModel | null = null) {
    const built: CarMeshes = model ? buildModelledCar(shape, look, model) : buildCarMesh(shape, look);
    this.group = built.group;
    this.bodyGroup = built.bodyGroup;
    this.wheelR = shape.wheelR;
    this.wheels = built.wheels;
    this.brakeMat = built.brakeMat;
    this.headMat = built.headMat;
    this.underglow = built.underglow;
    this.shell = built.body;
    this.glassMesh = built.glass;
    this.cockpitHidden = built.cockpitHidden ?? [];
    this.accentMat = built.accentMat ?? null;
    this.hasInterior = built.hasInterior;
    this.cockpitEye = built.cockpitEye;
    this.hoodEye = built.hoodEye;
    this.interior = built.interior;
    this.cabin = built.cabin ?? null;
    // The glass is opaque from outside, so nothing of the cabin can be seen
    // except from the seat: it is drawn only in the cockpit view.
    this.interior.visible = false;

    // Headlight beams: two additive cones that read as volumetric light in fog.
    // On a modelled car the lamps sit on the model's own light bar.
    const beamTex = makeShaftTexture();
    for (const s of [-1, 1]) {
      const anchor = model?.points[s < 0 ? 'head_l' : 'head_r'];
      const at = anchor
        ? new THREE.Vector3(anchor[0], anchor[1], anchor[2])
        : new THREE.Vector3(s * 0.5, shape.body[1]!.y1 - 0.18, shape.body[0]!.z + 0.1);
      const light = new THREE.SpotLight(0xdceaff, 360, 52, 0.42, 0.65, 1.7);
      light.position.copy(at);
      light.target.position.set(s * 0.9, 0.1, shape.body[0]!.z - 18);
      this.bodyGroup.add(light);
      this.bodyGroup.add(light.target);
      this.headlights.push(light);

      const beamGeo = new THREE.ConeGeometry(2.4, 15, 14, 1, true);
      beamGeo.rotateX(Math.PI / 2);
      beamGeo.translate(0, 0, -8);
      const beamMat = new THREE.MeshBasicMaterial({
        map: beamTex,
        color: 0x9fc4ff,
        transparent: true,
        opacity: 0.010,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
        toneMapped: false,
      });
      const beam = new THREE.Mesh(beamGeo, beamMat);
      beam.position.copy(at);
      beam.rotation.x = -0.035;
      beam.rotation.z = s * 0.02;
      this.bodyGroup.add(beam);
      this.beams.push(beam);
    }

    // Contact shadow: grounds the car on the wet road.
    const shadowMat = new THREE.MeshBasicMaterial({
      map: makeRadialSprite(), color: 0x000000, transparent: true, opacity: 0.55,
      depthWrite: false, toneMapped: false,
    });
    const shadow = new THREE.Mesh(new THREE.PlaneGeometry(3.1, 5.4), shadowMat);
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.y = 0.045;
    shadow.renderOrder = 3;
    this.group.add(shadow);

    // Underglow light (the only dynamic point light on the car).
    this.underglowLight = new THREE.PointLight(look.glow, 6, 7, 2);
    this.underglowLight.position.set(0, 0.1, 0);
    this.group.add(this.underglowLight);

    // Reverse lamp.
    this.reverseMat = new THREE.MeshStandardMaterial({
      color: 0x0a0a0c, emissive: 0xffffff, emissiveIntensity: 0, toneMapped: false,
    });
    this.reverseLight = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.05, 0.04), this.reverseMat);
    const tail = model?.points.tail;
    this.reverseLight.position.set(
      0,
      tail ? tail[1] - 0.085 : shape.body[shape.body.length - 2]!.y1 - 0.26,
      tail ? tail[2] - 0.006 : shape.body[shape.body.length - 1]!.z - 0.03,
    );
    this.bodyGroup.add(this.reverseLight);

    scene.add(this.group);
  }

  update(pos: THREE.Vector3, quat: THREE.Quaternion, vehicle: Vehicle, dt: number): void {
    this.group.position.copy(pos);
    this.group.quaternion.copy(quat);

    for (let i = 0; i < 4; i++) {
      const w = vehicle.wheels[i]!;
      this.wheelSpin[i]! -= w.omega * dt;
      const wheel = this.wheels[i]!;
      wheel.rotation.x = this.wheelSpin[i]!;
      if (w.steered) wheel.rotation.y = w.steerAngle;
      // Ride the suspension: compressed wheel sits higher relative to the body.
      wheel.position.y = this.wheelR + (w.compression - 0.085);
    }

    // Brake lights ramp with pedal + handbrake.
    const braking = Math.max(vehicle.input.brake, vehicle.input.handbrake);
    const target = braking > 0.05 ? 7.5 : 2.0;
    this.brakeGlow += (target - this.brakeGlow) * Math.min(1, 18 * dt);
    this.brakeMat.emissiveIntensity = this.brakeGlow;

    // Reverse lamp.
    const rev = vehicle.telemetry.gear === 0 ? 4 : 0;
    this.reverseMat.emissiveIntensity += (rev - this.reverseMat.emissiveIntensity) * Math.min(1, 14 * dt);

    // Headlights brighten with speed.
    const speedN = Math.min(1, vehicle.telemetry.speedKmh / 160);
    for (const h of this.headlights) h.intensity = 320 + speedN * 150;
    for (const b of this.beams) {
      (b.material as THREE.MeshBasicMaterial).opacity = 0.008 + speedN * 0.006;
    }
    this.headMat.emissiveIntensity = 2.6 + speedN * 1.2;

    // Underglow: cyan cruise, orange on nitro, magenta while drifting.
    const m = this.underglow.material as THREE.MeshBasicMaterial;
    if (vehicle.telemetry.nitroActive) {
      m.color.setHex(0xff7a2a);
      this.underglowLight.color.setHex(0xff7a2a);
      this.underglowLight.intensity = 12;
    } else if (vehicle.telemetry.drifting) {
      m.color.setHex(0xff2fbe);
      this.underglowLight.color.setHex(0xff2fbe);
      this.underglowLight.intensity = 9;
    } else {
      m.color.setHex(0x35e8ff);
      this.underglowLight.color.setHex(0x35e8ff);
      this.underglowLight.intensity = 5.5;
    }
    m.opacity = 0.26 + Math.sin(performance.now() * 0.004) * 0.04;
    // The rim rings wear the same neon as the pool under the car.
    this.accentMat?.color.copy(m.color);
  }

  setVisible(v: boolean): void { this.group.visible = v; }

  /** Hide the shell but keep the car's lights — used by the cockpit view. */
  setBodyVisible(v: boolean): void { this.bodyGroup.visible = v; }

  /**
   * Cockpit view: hide only the outer shell and the glass, keep the cabin.
   *
   * The shell is single-sided, so its faces would be culled from inside anyway —
   * but the glass is double-sided (it has to be, to read as a pane from outside)
   * and would sit as a tinted sheet across the driver's eye. Hiding it and the
   * paint leaves exactly the furniture a driver sees.
   */
  setCockpitMode(on: boolean): void {
    this.shell.visible = !on;
    this.glassMesh.visible = !on;
    for (const o of this.cockpitHidden) o.visible = !on;
    this.interior.visible = on;
    if (this.cabin) this.cabin.visible = on;
    // The underglow lamp sits 0.1 m below the floor and its range reaches the
    // headliner, so from inside it floods the whole cabin cyan. It exists to light
    // the road, and the road is not what you are looking at from the cockpit.
    this.underglowLight.visible = !on;
    this.underglow.visible = !on;
  }

  dispose(): void {
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) {
        m.geometry.dispose();
        const mat = m.material as THREE.Material | THREE.Material[];
        if (Array.isArray(mat)) mat.forEach((x) => x.dispose());
        else mat.dispose();
      }
    });
    this.group.removeFromParent();
  }
}
