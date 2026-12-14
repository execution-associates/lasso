// Bake one translucent field for the entire window. A CSS image can be shared
// by the rail, work area and preview without a live canvas under every pane.
const vertex = `#version 300 es
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`

const fragment = `#version 300 es
precision highp float;
uniform vec2 size;
uniform vec3 cool, rose, gold;
uniform float strength;
out vec4 pixel;

// A soft fold with a narrow lit crest and a long falloff on one side.
float fold(float d) {
  return 0.48 * exp(-abs(d) * 56.0) + 0.52 * exp(-abs(d) * (d < 0.0 ? 7.0 : 22.0));
}

void main() {
  vec2 uv = gl_FragCoord.xy / size;
  float x = uv.x;
  float y = uv.y;
  float sweep = y - 0.42 * x + 0.13 * sin(5.2 * x + 1.4 * y);
  float upper = smoothstep(0.15, 1.25, x * 0.65 + y * 0.65);
  float lower = smoothstep(0.1, 1.2, (1.0 - x) * 0.8 + (1.0 - y) * 0.5);
  float a = upper * (0.44 + 0.56 * fold(sweep - 0.49));
  float b = lower * (0.34 + 0.52 * fold(sweep - 0.21 + 0.18 * cos(x * 4.0)));
  vec3 tint = (a * mix(cool, rose, upper) + b * mix(rose, gold, lower)) / max(a + b, 0.001);
  // Dither alpha before quantization so even Subtle keeps a smooth falloff.
  float noise = fract(52.982 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  pixel = vec4(tint, clamp(strength * (a + b) + (noise - 0.5) / 255.0, 0.0, 1.0));
}`

const createRenderer = () => {
  const canvas = document.createElement("canvas")
  const gl = canvas.getContext("webgl2", {
    antialias: false,
    depth: false,
    premultipliedAlpha: false,
    powerPreference: "low-power",
    failIfMajorPerformanceCaveat: true,
  })
  if (!gl) return null
  const program = gl.createProgram()
  if (!program) return null
  const attach = (type: number, source: string) => {
    const shader = gl.createShader(type)
    if (!shader) return
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    gl.attachShader(program, shader)
    gl.deleteShader(shader)
  }
  attach(gl.VERTEX_SHADER, vertex)
  attach(gl.FRAGMENT_SHADER, fragment)
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program)
    return null
  }
  gl.useProgram(program)
  canvas.addEventListener("webglcontextlost", () => {
    // The last image remains usable. A later theme change gets a fresh context.
    renderer = undefined
  })
  return { canvas, gl, program }
}

let renderer: ReturnType<typeof createRenderer> | undefined

export const renderGlow = async (
  width: number,
  height: number,
  colors: ReadonlyArray<readonly [number, number, number]>,
  strength: number,
): Promise<Blob | null> => {
  try {
    if (renderer === undefined) renderer = createRenderer()
    if (!renderer) return null
    const { canvas, gl, program } = renderer
    canvas.width = width
    canvas.height = height
    gl.viewport(0, 0, width, height)
    gl.uniform2f(gl.getUniformLocation(program, "size"), width, height)
    gl.uniform1f(gl.getUniformLocation(program, "strength"), strength)
    colors.forEach(([r, g, b], i) => {
      const name = ["cool", "rose", "gold"][i]!
      gl.uniform3f(gl.getUniformLocation(program, name), r / 255, g / 255, b / 255)
    })
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    if (gl.isContextLost() || gl.getError() !== gl.NO_ERROR) return null
    // toBlob snapshots synchronously, even if another draw starts before it resolves.
    return new Promise<Blob | null>((resolve) => canvas.toBlob(resolve)).catch(() => null)
  } catch {
    return null
  } finally {
    // No full-size drawing buffer retained between theme changes.
    if (renderer) renderer.canvas.width = renderer.canvas.height = 1
  }
}
