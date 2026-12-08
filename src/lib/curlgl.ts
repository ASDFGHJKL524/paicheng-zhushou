/**
 * WebGL page turn.
 *
 * The sheet is one textured grid. Near the fold the strips lift, compress and go
 * through a lighting curve; past the fold they collapse onto the crease so the
 * next page shows through. Everything below is the result of iterating in
 * `.tmp/curl-lab.html` with the same shader, so the numbers here are the ones
 * that were actually looked at.
 */

export class PageCurl {
  private gl: WebGLRenderingContext;
  private program: WebGLProgram;
  private texture: WebGLTexture;
  private uAxisY: WebGLUniformLocation | null;
  private uFold: WebGLUniformLocation | null;
  private uDir: WebGLUniformLocation | null;
  private count: number;

  constructor(private canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl', {
      antialias: true,
      alpha: false,
      premultipliedAlpha: false,
      preserveDrawingBuffer: true,
    });
    if (!gl) throw new Error('no webgl');
    this.gl = gl;

    const vs = `
      precision mediump float;
      attribute vec2 uv;
      uniform float axisY;
      uniform float fold;
      uniform float dir;
      varying vec2 vUv;

      void main() {
        vUv = uv;
        float u = axisY > 0.5 ? uv.y : uv.x;
        float d = dir > 0.0 ? u - fold : fold - u;
        float bend = sin(clamp(max(d, 0.0) / 0.14, 0.0, 1.0) * 1.5707963);

        // Past the curl the sheet has turned over. Those vertices collapse onto
        // the crease: pushing them far away instead would leave a huge triangle
        // stretched across the screen and smear the whole page grey.
        float gone = d > 0.14 ? 1.0 : 0.0;
        float pos = d <= 0.0 ? u : fold + dir * max(d, 0.0) * (1.0 - 0.6 * bend);
        pos = mix(pos, fold, gone);

        vec2 p = axisY > 0.5 ? vec2(uv.x, 1.0 - pos) : vec2(pos, 1.0 - uv.y);
        gl_Position = vec4(p * 2.0 - 1.0, gone > 0.5 ? 0.0 : bend * 0.3, 1.0);
      }
    `;

    const fs = `
      precision mediump float;
      uniform sampler2D tex;
      uniform float axisY;
      uniform float fold;
      uniform float dir;
      varying vec2 vUv;

      void main() {
        float u = axisY > 0.5 ? vUv.y : vUv.x;
        float d = dir > 0.0 ? u - fold : fold - u;
        if (d > 0.14) discard;

        // A dark crease on the flat side, a lit curl on the turned side. The
        // flat side must only be shaded *next to* the crease: using max(d, 0)
        // there gives 1 everywhere and dims the whole page.
        float nearCurl = clamp(1.0 - max(d, 0.0) / 0.14, 0.0, 1.0);
        float nearFlat = clamp(1.0 + d / 0.14, 0.0, 1.0);
        float lit = d > 0.0
          ? (0.72 + 0.42 * cos((1.0 - nearCurl) * 2.6))
          : (1.0 - 0.16 * nearFlat * nearFlat);

        vec3 c = texture2D(tex, vUv).rgb * lit;
        gl_FragColor = vec4(c, 1.0);
      }
    `;

    const program = gl.createProgram()!;
    gl.attachShader(program, this.shader(gl, gl.VERTEX_SHADER, vs));
    gl.attachShader(program, this.shader(gl, gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(gl.getProgramInfoLog(program) ?? 'link');
    }
    gl.useProgram(program);
    this.program = program;

    // A full grid: a vertical turn folds along y, so y needs resolution too.
    const SEG = 96;
    const verts: number[] = [];
    const idx: number[] = [];
    for (let j = 0; j <= SEG; j++) {
      for (let i = 0; i <= SEG; i++) verts.push(i / SEG, j / SEG);
    }
    const row = SEG + 1;
    for (let j = 0; j < SEG; j++) {
      for (let i = 0; i < SEG; i++) {
        const a = j * row + i;
        idx.push(a, a + 1, a + row, a + 1, a + row + 1, a + row);
      }
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(verts), gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(idx), gl.STATIC_DRAW);
    this.count = idx.length;

    const uv = gl.getAttribLocation(program, 'uv');
    gl.enableVertexAttribArray(uv);
    gl.vertexAttribPointer(uv, 2, gl.FLOAT, false, 0, 0);

    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    // Row 0 of the source canvas is the top of the page, and the shader flips y
    // when building clip space, so the texture must not be flipped here.
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.texture = tex;

    this.uAxisY = gl.getUniformLocation(program, 'axisY');
    this.uFold = gl.getUniformLocation(program, 'fold');
    this.uDir = gl.getUniformLocation(program, 'dir');
    gl.clearColor(0.94, 0.94, 0.93, 1);
  }

  private shader(gl: WebGLRenderingContext, type: number, src: string): WebGLShader {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
      throw new Error(gl.getShaderInfoLog(s) ?? 'shader');
    }
    return s;
  }

  setSource(source: HTMLCanvasElement): void {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
  }

  resize(cssWidth: number, cssHeight: number): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.round(cssWidth * dpr);
    this.canvas.height = Math.round(cssHeight * dpr);
    this.canvas.style.width = `${cssWidth}px`;
    this.canvas.style.height = `${cssHeight}px`;
    this.gl.viewport(0, 0, this.canvas.width, this.canvas.height);
  }

  draw(progress: number, axisY: boolean, forward: boolean): void {
    const gl = this.gl;
    const p = Math.max(0, Math.min(1, progress));
    gl.useProgram(this.program);
    gl.uniform1f(this.uAxisY, axisY ? 1 : 0);
    gl.uniform1f(this.uFold, forward ? 1 - p : p);
    gl.uniform1f(this.uDir, forward ? 1 : -1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawElements(gl.TRIANGLES, this.count, gl.UNSIGNED_SHORT, 0);
  }

  dispose(): void {
    this.gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}
