// 摄影机朝向单独插值。若直接插值注视点，从近处的载台切换到远处的屏墙时，
// 两个点相差几公里，近端的同一段位移会产生大得多的转角。
const TAU = Math.PI * 2;

function channels(v, previousYaw) {
  const x = v[3] - v[0], y = v[4] - v[1], z = v[5] - v[2];
  let yaw = Math.atan2(x, z);
  if (previousYaw != null) yaw += Math.round((previousYaw - yaw) / TAU) * TAU;
  return [...v.slice(0, 3), yaw, Math.atan2(y, Math.hypot(x, z)),
    Math.log(Math.max(.01, Math.hypot(x, y, z))), Math.log(Math.tan(v[6] * Math.PI / 360))];
}

function view([x, y, z, yaw, pitch, logDist, logTan]) {
  const d = Math.exp(logDist), h = d * Math.cos(pitch);
  return [x, y, z, x + h * Math.sin(yaw), y + d * Math.sin(pitch), z + h * Math.cos(yaw),
    Math.atan(Math.exp(logTan)) * 360 / Math.PI];
}

// 只在机位或画幅改变时解一次夹持三次样条。首尾速度为零，经过中间机位时
// 位置、速度与加速度连续。抽帧、倒放与实时播放使用同一条解析轨迹。
export function observationPath(keys) {
  const n = keys.length - 1, knots = [];
  for (const { t, v } of keys) knots.push({ t, a: channels(v, knots.at(-1)?.a[3]) });
  const speeds = knots.map(() => Array(7).fill(0)), upper = Array(n).fill(0);
  for (let i = 1; i < n; i++) {
    const p = knots[i-1], q = knots[i], r = knots[i+1];
    const h = q.t - p.t, g = r.t - q.t, denom = 2*(h + g) - g*upper[i-1];
    upper[i] = h / denom;
    speeds[i] = q.a.map((v, j) => {
      const rhs = 3 * (g * (v - p.a[j]) / h + h * (r.a[j] - v) / g);
      return (rhs - g * speeds[i-1][j]) / denom;
    });
  }
  for (let i = n-1; i > 0; i--) {
    for (let j = 0; j < 7; j++) speeds[i][j] -= upper[i] * speeds[i+1][j];
  }
  return t => {
    if (t <= 0) return keys[0].v;
    if (t >= 1) return keys[n].v;
    let i = 0;
    while (i < n-1 && t > knots[i+1].t) i++;
    const a = knots[i], b = knots[i+1], span = b.t - a.t, u = (t-a.t) / span, w = 1 - u;
    return view(a.a.map((v, j) => v + (b.a[j] - v)*u*u*(3-2*u)
      + u*w*span*(w*speeds[i][j] - u*speeds[i+1][j])));
  };
}
