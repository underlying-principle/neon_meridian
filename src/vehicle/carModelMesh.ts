/**
 * The Blender-built car.
 *
 * Where the lofted shell in carMesh.ts generates everything from the profile,
 * this one assembles a model that was actually modelled: a subdivided body
 * with its canopy set in, shut lines lying on the skin, light bars that follow
 * the nose and tail, a wing with an aerofoil section, and wheels with a dish
 * and spokes. The file carries geometry only; every material is made here, so
 * paint, glow and wheel colour stay live settings.
 *
 * The whole exterior is seven meshes and each wheel is three, which is what
 * lets the car keep its detail: the lofted car spent about sixty draws, three
 * times over once the shadow and reflection passes had submitted it too.
 */
import * as THREE from 'three';
import { makeRadialSprite } from '../render/textures.ts';
import { REFLECT_LAYER } from '../render/reflection.ts';
import type { CarModel } from './carModel.ts';
import { buildInterior, hoodEyePoint, type CarLook, type CarMeshes, type CarShape } from './carMesh.ts';

/** Mesh name in the model file -> what it is made of at run time. */
type Finish = 'paint' | 'glass' | 'carbon' | 'seam' | 'chrome' | 'head' | 'tail' | 'rubber' | 'wheel' | 'ring';

const FINISH: Record<string, Finish> = {
  body: 'paint', glass: 'glass', trim: 'carbon', seam: 'seam', chrome: 'chrome',
  head: 'head', tail: 'tail', tyre: 'rubber', rim: 'wheel', ring: 'ring',
};

export function buildModelledCar(shape: CarShape, look: CarLook, model: CarModel): CarMeshes {
  const group = new THREE.Group();
  group.name = `car_${shape.id}`;

  // The model is authored in ground space (y = 0 is the road). The physics body
  // sits at ride height, so everything is shifted down inside a child group.
  const RIDE = shape.wheelR + 0.435;
  const inner = new THREE.Group();
  inner.position.y = -RIDE;
  group.add(inner);

  // ---- Materials ----------------------------------------------------------
  // Base coat plus clearcoat. Metalness stays low because the clearcoat is what
  // puts the sharp highlight on the stampings; a metallic base this dark kills
  // the diffuse term and the car reads as black plastic.
  const paint = new THREE.MeshPhysicalMaterial({
    color: look.paint,
    metalness: 0.26,
    roughness: 0.30,
    clearcoat: 1.0,
    clearcoatRoughness: 0.05,
    envMap: look.envMap ?? null,
    envMapIntensity: 1.35,
  });
  // Grazing-angle lift: without it a dark car at night is a silhouette, and the
  // shoulder and beltline creases the model was built for never show.
  paint.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <emissivemap_fragment>',
      /* glsl */`
      #include <emissivemap_fragment>
      {
        vec3 Vv = normalize( vViewPosition );
        float fres = pow( 1.0 - clamp( dot( normal, Vv ), 0.0, 1.0 ), 5.0 );
        totalEmissiveRadiance += vec3( 0.30, 0.36, 0.48 ) * fres * 0.34;
      }
      `,
    );
  };
  const env = look.envMap ?? null;
  const glass = new THREE.MeshPhysicalMaterial({
    // A near-black base makes a mirror that reflects nothing. A dark slate with
    // a low roughness reads as tinted glass and still catches every lamp.
    color: 0x1c2632,
    metalness: 0.55,
    roughness: 0.04,
    clearcoat: 1.0,
    clearcoatRoughness: 0.01,
    envMap: env,
    envMapIntensity: 3.4,
    emissive: 0x0a1219,
    emissiveIntensity: 0.5,
    side: THREE.DoubleSide,
  });
  const carbon = new THREE.MeshPhysicalMaterial({
    color: 0x14161b, metalness: 0.5, roughness: 0.44, clearcoat: 0.7, clearcoatRoughness: 0.22,
    envMap: env, envMapIntensity: 1.0,
  });
  const seam = new THREE.MeshStandardMaterial({ color: 0x040508, metalness: 0.1, roughness: 0.92 });
  // Headlining and pillar trim: matte, so the cabin reads as cloth and plastic
  // around the driver rather than as more bodywork.
  const trimCloth = new THREE.MeshStandardMaterial({ color: 0x1b1d24, roughness: 0.9, metalness: 0.02 });
  const chrome = new THREE.MeshStandardMaterial({
    color: 0xd6dbe4, metalness: 1.0, roughness: 0.14, envMap: env, envMapIntensity: 1.6,
  });
  const rubber = new THREE.MeshStandardMaterial({
    color: 0x16171b, roughness: 0.78, metalness: 0.04, envMap: env, envMapIntensity: 0.8,
  });
  // Metalness 0.92 in a dark canyon reflects a dark canyon; a little less
  // keeps the rim reading as metal under a single street lamp.
  const wheel = new THREE.MeshStandardMaterial({
    color: look.wheelColor, metalness: 0.58, roughness: 0.28, envMap: env, envMapIntensity: 2.6,
  });
  const ring = new THREE.MeshBasicMaterial({ color: look.glow, toneMapped: false });
  const headMat = new THREE.MeshStandardMaterial({
    color: 0x0a0c10, emissive: 0xcfeaff, emissiveIntensity: 2.4, toneMapped: false,
  });
  const brakeMat = new THREE.MeshStandardMaterial({
    color: 0x180406, emissive: 0xff1a24, emissiveIntensity: 1.45, toneMapped: false,
  });
  const finish: Record<Finish, THREE.Material> = {
    paint, glass, carbon, seam, chrome, head: headMat, tail: brakeMat, rubber, wheel, ring,
  };

  // ---- Geometry -----------------------------------------------------------
  const source = new Map(model.meshes.map((m) => [m.name, m]));

  /** One mesh of the file as a renderable geometry; `mirror` reflects it across x. */
  const geometry = (name: string, mirror = false): THREE.BufferGeometry | null => {
    const m = source.get(name);
    if (!m) return null;
    const positions = new Float32Array(m.positions);
    const indices = new Uint16Array(m.indices);
    if (mirror) {
      // Reflecting flips the winding, so each triangle is turned back around to
      // keep its front face outward.
      for (let i = 0; i < positions.length; i += 3) positions[i] = -positions[i]!;
      for (let i = 0; i < indices.length; i += 3) {
        const t = indices[i + 1]!;
        indices[i + 1] = indices[i + 2]!;
        indices[i + 2] = t;
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    g.setIndex(new THREE.BufferAttribute(indices, 1));
    g.computeVertexNormals();
    g.computeBoundingSphere();
    return g;
  };

  let body = new THREE.Mesh();
  let glassMesh = new THREE.Mesh();
  const cockpitHidden: THREE.Object3D[] = [];
  for (const [name, kind] of Object.entries(FINISH)) {
    if (kind === 'rubber' || kind === 'wheel' || kind === 'ring') continue; // wheels, below
    const geo = geometry(name);
    if (!geo) continue;
    const mesh = new THREE.Mesh(geo, finish[kind]);
    mesh.name = `car_${name}`;
    // Only the big opaque shapes are worth a shadow, and only what a road
    // reflection could plausibly show is submitted to that pass.
    mesh.castShadow = kind === 'paint' || kind === 'carbon';
    mesh.receiveShadow = kind === 'paint';
    mesh.layers.enable(REFLECT_LAYER);
    inner.add(mesh);
    if (name === 'body') body = mesh;
    else if (name === 'glass') glassMesh = mesh;
    // The headlight bar stays in the cockpit view: with the shell hidden it is
    // the one thing left marking where the nose is.
    else if (name !== 'head') cockpitHidden.push(mesh);
  }

  // One wheel is stored; four are placed. The left pair gets mirrored
  // geometry rather than a negative scale, so each keeps correct front faces.
  const wheelGeo = {
    right: ['tyre', 'rim', 'ring'].map((n) => geometry(n)),
    left: ['tyre', 'rim', 'ring'].map((n) => geometry(n, true)),
  };
  const wheelMats: THREE.Material[] = [rubber, wheel, ring];
  const wheels: THREE.Group[] = [];
  const halfTrack = shape.track / 2;
  const placement: [number, number][] = [
    [-halfTrack, -shape.wheelbase / 2], [halfTrack, -shape.wheelbase / 2],
    [-halfTrack, shape.wheelbase / 2], [halfTrack, shape.wheelbase / 2],
  ];
  for (const [x, z] of placement) {
    const wg = new THREE.Group();
    const geos = x < 0 ? wheelGeo.left : wheelGeo.right;
    geos.forEach((geo, i) => {
      if (!geo) return;
      const mesh = new THREE.Mesh(geo, wheelMats[i]!);
      mesh.name = `wheel_${i}`;
      mesh.castShadow = i === 0;
      wg.add(mesh);
    });
    wg.position.set(x, shape.wheelR, z);
    wg.rotation.order = 'YXZ';
    inner.add(wg);
    wheels.push(wg);
  }

  // ---- Cabin, lamps' anchors, glow ---------------------------------------
  // The inside of the greenhouse comes from the model too: roof, pillars and
  // door skins exactly where the outer shell has them. The outer body is a
  // single surface and is invisible from behind it, so without this the driver's
  // seat has no roof. It is only ever drawn in the cockpit view.
  const cabinGeo = geometry('cabin');
  const cabin = cabinGeo ? new THREE.Mesh(cabinGeo, trimCloth) : undefined;
  if (cabin) {
    cabin.name = 'car_cabin';
    cabin.visible = false;
    inner.add(cabin);
  }
  const { interior, hasInterior, cockpitEye } = buildInterior(shape, RIDE, !!cabin, look.glow);
  inner.add(interior);

  const point = (name: string, fallback: THREE.Vector3): THREE.Vector3 => {
    const p = model.points[name];
    return p ? new THREE.Vector3(p[0], p[1], p[2]) : fallback;
  };
  const S = shape.body;
  const tailZ = S[S.length - 1]!.z;
  const exhausts = [
    point('exhaust_l', new THREE.Vector3(-0.4, 0.3, tailZ)),
    point('exhaust_r', new THREE.Vector3(0.4, 0.3, tailZ)),
  ];

  const glowMat = new THREE.MeshBasicMaterial({
    color: look.glow, transparent: true, opacity: 0.34, map: makeRadialSprite(),
    blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
  });
  const underglow = new THREE.Mesh(new THREE.PlaneGeometry(2.1, 3.9), glowMat);
  underglow.rotation.x = -Math.PI / 2;
  underglow.position.y = -RIDE + 0.03;
  group.add(underglow);

  return {
    group, bodyGroup: inner, body, glass: glassMesh, wheels, brakeMat, headMat,
    underglow, exhausts, interior, hasInterior, cockpitEye,
    hoodEye: hoodEyePoint(shape, RIDE), cabin, cockpitHidden, accentMat: ring,
  };
}
