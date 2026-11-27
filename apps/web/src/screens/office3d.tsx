/** Lazy chunk: optional 3D office (three.js). Falls back to 2D on WebGL failure / context loss. */
import { useEffect, useRef } from 'react';
import * as THREE from 'three';

export interface Room3D { key: string; label: string; x: number; z: number; occupants: { id: string; name: string; color: string }[] }
export default function Office3D({ rooms, quality, onRoom, onFail }: { rooms: Room3D[]; quality: 'low' | 'high'; onRoom: (k: string) => void; onFail: (why: string) => void }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = host.current!;
    let renderer: THREE.WebGLRenderer;
    try { renderer = new THREE.WebGLRenderer({ antialias: quality === 'high', powerPreference: 'low-power' }); } catch (e) { onFail(`WebGL 사용 불가: ${(e as Error).message}`); return; }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, quality === 'high' ? 2 : 1));
    renderer.setSize(el.clientWidth, el.clientHeight);
    renderer.shadowMap.enabled = quality === 'high';
    el.appendChild(renderer.domElement);
    const canvas = renderer.domElement;
    const lost = (ev: Event) => { ev.preventDefault(); onFail('WebGL 컨텍스트가 손실되어 2D로 전환했습니다'); };
    canvas.addEventListener('webglcontextlost', lost);
    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#070B13');
    scene.fog = new THREE.Fog('#070B13', 30, 70);
    const camera = new THREE.PerspectiveCamera(42, el.clientWidth / el.clientHeight, 0.1, 200);
    const target = new THREE.Vector3(0, 0, 0);
    let angle = 0.8, dist = 34, tAngle = angle;
    const place = () => { camera.position.set(Math.cos(angle) * dist, 22, Math.sin(angle) * dist); camera.lookAt(target); };
    place();
    scene.add(new THREE.HemisphereLight('#a5b4fc', '#0b1020', 0.7));
    const sun = new THREE.DirectionalLight('#ffffff', 1.1);
    sun.position.set(12, 24, 8);
    sun.castShadow = quality === 'high';
    if (sun.castShadow) { sun.shadow.mapSize.set(1024, 1024); sun.shadow.camera.left = -30; sun.shadow.camera.right = 30; sun.shadow.camera.top = 30; sun.shadow.camera.bottom = -30; }
    scene.add(sun);
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(80, 60), new THREE.MeshStandardMaterial({ color: '#0F1626', roughness: 0.9, metalness: 0.05 }));
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    scene.add(floor);
    const grid = new THREE.GridHelper(80, 40, '#1E2A44', '#141C2E');
    scene.add(grid);
    const pickables: THREE.Object3D[] = [];
    const disposables: { dispose(): void }[] = [];
    const avatars: THREE.Mesh[] = [];
    for (const r of rooms) {
      const g = new THREE.Group();
      g.position.set(r.x, 0, r.z);
      const busy = r.occupants.length > 0;
      const baseMat = new THREE.MeshStandardMaterial({ color: busy ? '#1F2A4A' : '#151D30', roughness: 0.6, metalness: 0.15, emissive: busy ? '#2A3A8A' : '#000000', emissiveIntensity: busy ? 0.25 : 0 });
      const base = new THREE.Mesh(new THREE.BoxGeometry(9, 0.4, 7), baseMat);
      base.position.y = 0.2; base.castShadow = base.receiveShadow = quality === 'high';
      base.userData.room = r.key;
      g.add(base);
      pickables.push(base);
      const wallMat = new THREE.MeshStandardMaterial({ color: '#2D394C', transparent: true, opacity: 0.35, roughness: 0.2, metalness: 0.3 });
      for (const [w, d, x, z] of [[9, 0.15, 0, -3.5], [0.15, 7, -4.5, 0]] as const) { const m = new THREE.Mesh(new THREE.BoxGeometry(w, 2.2, d), wallMat); m.position.set(x, 1.5, z); g.add(m); }
      const deskMat = new THREE.MeshStandardMaterial({ color: '#3B4960', roughness: 0.5 });
      const desk = new THREE.Mesh(new THREE.BoxGeometry(3, 0.8, 1.4), deskMat); desk.position.set(0, 0.8, -1.2); g.add(desk);
      r.occupants.forEach((o, i) => {
        const mat = new THREE.MeshStandardMaterial({ color: o.color, emissive: o.color, emissiveIntensity: 0.35, roughness: 0.3 });
        const a = new THREE.Mesh(quality === 'high' ? new THREE.IcosahedronGeometry(0.55, 1) : new THREE.OctahedronGeometry(0.55), mat);
        a.position.set(-2.5 + (i % 4) * 1.6, 1.4, 1.2 + Math.floor(i / 4) * 1.4);
        a.castShadow = quality === 'high';
        a.userData.phase = i * 0.7;
        g.add(a); avatars.push(a); disposables.push(mat, a.geometry);
      });
      // label sprite
      const c = document.createElement('canvas'); c.width = 512; c.height = 96;
      const ctx = c.getContext('2d')!; ctx.font = '600 40px system-ui, sans-serif'; ctx.fillStyle = busy ? '#C7D2FE' : '#8796AD'; ctx.fillText(`${r.label}${busy ? ` · ${r.occupants.length}` : ''}`, 10, 60);
      const tex = new THREE.CanvasTexture(c);
      const spr = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true }));
      spr.scale.set(8, 1.5, 1); spr.position.set(0, 3.4, 0);
      g.add(spr);
      disposables.push(baseMat, wallMat, deskMat, tex, base.geometry, desk.geometry);
      scene.add(g);
    }
    const ray = new THREE.Raycaster();
    const mouse = new THREE.Vector2();
    const onClick = (ev: MouseEvent) => { const b = canvas.getBoundingClientRect(); mouse.set(((ev.clientX - b.left) / b.width) * 2 - 1, -((ev.clientY - b.top) / b.height) * 2 + 1); ray.setFromCamera(mouse, camera); const hit = ray.intersectObjects(pickables)[0]; if (hit) onRoom(hit.object.userData.room as string); };
    let drag: number | null = null;
    const down = (e: PointerEvent) => { drag = e.clientX; };
    const move = (e: PointerEvent) => { if (drag !== null) { tAngle += (e.clientX - drag) * 0.005; drag = e.clientX; } };
    const up = () => { drag = null; };
    const wheel = (e: WheelEvent) => { e.preventDefault(); dist = Math.max(18, Math.min(55, dist + e.deltaY * 0.02)); };
    canvas.addEventListener('click', onClick); canvas.addEventListener('pointerdown', down); window.addEventListener('pointermove', move); window.addEventListener('pointerup', up); canvas.addEventListener('wheel', wheel, { passive: false });
    const ro = new ResizeObserver(() => { renderer.setSize(el.clientWidth, el.clientHeight); camera.aspect = el.clientWidth / el.clientHeight; camera.updateProjectionMatrix(); });
    ro.observe(el);
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches || document.documentElement.dataset.motion === 'off';
    let raf = 0, visible = true;
    const io = new IntersectionObserver(([e]) => { visible = e.isIntersecting; });
    io.observe(el);
    const clock = new THREE.Clock();
    const loop = () => {
      raf = requestAnimationFrame(loop);
      if (!visible || document.hidden) return; // stop rendering off-screen
      const t = clock.getElapsedTime();
      angle += (tAngle - angle) * 0.08; // eased camera (≈300–500ms feel)
      if (!reduced) avatars.forEach((a) => { a.position.y = 1.4 + Math.sin(t * 1.6 + a.userData.phase) * 0.12; a.rotation.y = t * 0.6; });
      place();
      renderer.render(scene, camera);
    };
    loop();
    return () => {
      cancelAnimationFrame(raf); ro.disconnect(); io.disconnect();
      canvas.removeEventListener('webglcontextlost', lost); canvas.removeEventListener('click', onClick); canvas.removeEventListener('pointerdown', down); window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up);
      disposables.forEach((d) => d.dispose()); floor.geometry.dispose(); (floor.material as THREE.Material).dispose(); grid.dispose();
      renderer.dispose(); el.removeChild(canvas);
    };
  }, [rooms, quality]); // eslint-disable-line react-hooks/exhaustive-deps
  return <div ref={host} style={{ position: 'absolute', inset: 0 }} role="img" aria-label="3D AI 사무실 — 방을 클릭하면 해당 기능으로 이동" />;
}
