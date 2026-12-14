// Regattatonnen und weisse Bojen am Naturschutzgebiet (Koordinaten in m ab Kartenmitte, aus revier.json)
import * as THREE from 'three';

export function buoyMarks(revier) {
  const group = new THREE.Group(), buoys = [];
  const spot = new THREE.Matrix4(), points = revier.linien.flat();
  const white = new THREE.InstancedMesh(new THREE.SphereGeometry(11, 8, 6), new THREE.MeshBasicMaterial({ color: '#ffffff' }), points.length);
  points.forEach(([x, y], i) => white.setMatrixAt(i, spot.makeTranslation(x, y, 6)));
  white.userData.layer = 'reserve';
  group.add(white);

  // Tonne wie auf dem Wasser: orange Kugel, kurzer Stab, weisses Faehnchen mit der Nummer. Masse in Kugelradien.
  const ball = new THREE.SphereGeometry(1, 24, 18, 0, 2 * Math.PI, 0, 0.74 * Math.PI);   // unten abgeschnitten: liegt im Wasser
  ball.rotateX(Math.PI / 2);
  ball.translate(0, 0, 0.68);
  const orange = new THREE.MeshLambertMaterial({ color: '#f57c00', emissive: '#f57c00', emissiveIntensity: 0.55 });
  const from = new THREE.Vector3(0, 0, 1.6), to = new THREE.Vector3(0.45, 0, 2.55);
  const staff = new THREE.CylinderGeometry(0.09, 0.09, from.distanceTo(to), 8);
  staff.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), to.clone().sub(from).normalize()));
  staff.translate((from.x + to.x) / 2, 0, (from.z + to.z) / 2);
  const metal = new THREE.MeshLambertMaterial({ color: '#8d9297' });
  for (const [nr, [x, y]] of Object.entries(revier.tonnen)) {
    const pic = document.createElement('canvas');
    pic.width = pic.height = 128;
    const c = pic.getContext('2d');
    c.fillStyle = '#fbf8ec'; c.strokeStyle = '#444'; c.lineWidth = 6;
    c.fillRect(8, 8, 112, 112); c.strokeRect(8, 8, 112, 112);
    c.fillStyle = '#111'; c.font = 'bold 92px system-ui, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle';
    c.fillText(nr, 64, 70);
    const map = new THREE.CanvasTexture(pic);
    map.colorSpace = THREE.SRGBColorSpace;
    const flag = new THREE.Sprite(new THREE.SpriteMaterial({ map }));   // dreht sich immer zum Betrachter
    flag.position.set(to.x, 0, to.z + 0.8);
    flag.scale.set(2.2, 2.2, 1);
    const buoy = new THREE.Group();
    buoy.add(new THREE.Mesh(ball, orange), new THREE.Mesh(staff, metal), flag);
    buoy.position.set(x, y, 8);
    buoy.userData.layer = 'buoys';
    group.add(buoy);
    buoys.push(buoy);
  }

  // in der Uebersicht klein, aber erkennbar; beim Heranzoomen wachsend bis zu einer Obergrenze
  const scale = (camera, height) => {
    const perPixel = 2 * Math.tan(camera.fov * Math.PI / 360) / (height || 1);
    for (const b of buoys) {
      const d = camera.position.distanceTo(b.position);
      const pixels = Math.min(34, Math.max(9, 10 * Math.sqrt(9000 / d)));
      b.scale.setScalar(pixels / 2 * perPixel * d);
    }
  };
  return { group, scale };
}
