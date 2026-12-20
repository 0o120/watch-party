import type { Hdr } from './hdr'

const vertex = `#version 300 es
out vec2 uv;
uniform int turn;
uniform bool flip;
void main(){
 vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);
 gl_Position=vec4(p*2.-1.,0.,1.);
 uv=vec2(p.x,1.-p.y);
 if(flip)uv.x=1.-uv.x;
 if(turn==1)uv=vec2(uv.y,1.-uv.x);
 if(turn==2)uv=1.-uv;
 if(turn==3)uv=vec2(1.-uv.y,uv.x);
}`

const fragment = `#version 300 es
precision highp float;
uniform sampler2D picture;
uniform bool pq;
uniform int gamut;
in vec2 uv;
out vec4 pixel;

// BT.2100 PQ EOTF. Output units are cd/m².
vec3 pqLight(vec3 signal){
 vec3 v=pow(signal,vec3(32./2523.));
 return 10000.*pow(max(v-3424./4096.,0.)/(2413./128.-2392./128.*v),vec3(16384./2610.));
}
// HLG inverse OETF and reference OOTF for a 1000-nit display.
vec3 hlgLight(vec3 signal){
 vec3 linear=mix(signal*signal/3.,(exp((signal-.55991073)/.17883277)+.28466892)/12.,greaterThan(signal,vec3(.5)));
 return 1000.*linear*pow(dot(linear,vec3(.2627,.678,.0593)),.2);
}
void main(){
 vec3 signal=texture(picture,uv).rgb;
 vec3 rgb=pq?pqLight(signal):hlgLight(signal);
 if(gamut==1)rgb=mat3(1.660491,-.124550,-.018151,-.587641,1.132900,-.100579,-.072850,-.008350,1.118730)*rgb;
 if(gamut==2)rgb=mat3(1.22494,-.04206,-.01964,-.22494,1.04206,-.07864,0.,0.,1.09828)*rgb;
 // Compress luminance with a smooth shoulder, then compress only the
 // chroma that would fall outside the BT.709/sRGB display gamut.
 float y=max(dot(rgb,vec3(.2126,.7152,.0722)),0.);
 float gray=y/(100.+y);
 vec3 chroma=(rgb-y)/(100.+y);
 float scale=min(1.,min((1.-gray)/max(.000001,max(chroma.r,max(chroma.g,chroma.b))),
    gray/max(.000001,-min(chroma.r,min(chroma.g,chroma.b)))));
 vec3 linear=clamp(vec3(gray)+scale*chroma,0.,1.);
 vec3 color=mix(12.92*linear,1.055*pow(linear,vec3(1./2.4))-.055,greaterThan(linear,vec3(.0031308)));
 pixel=vec4(color,1.);
}`

// The display and encoder use the same transfer function. Import the source
// signal without implicit browser color conversion to avoid mapping it twice.
export class ToneMapper {
  private gl: WebGL2RenderingContext
  private program: WebGLProgram
  private texture: WebGLTexture
  private first = true
  constructor(canvas: OffscreenCanvas | HTMLCanvasElement, hdr: Hdr, rotation = 0, flip = false) {
    const gl = canvas.getContext('webgl2', {
      alpha: false,
      depth: false,
      stencil: false,
      antialias: false,
      preserveDrawingBuffer: true,
    }) as WebGL2RenderingContext | null
    if (!gl) throw new Error('WebGL 2 is unavailable.')
    this.gl = gl
    const program = (this.program = gl.createProgram()!)
    for (const [type, code] of [
      [gl.VERTEX_SHADER, vertex],
      [gl.FRAGMENT_SHADER, fragment],
    ] as const) {
      const shader = gl.createShader(type)!
      gl.shaderSource(shader, code)
      gl.compileShader(shader)
      gl.attachShader(program, shader)
      gl.deleteShader(shader)
    }
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS))
      throw new Error('Could not create the HDR shader.')
    gl.useProgram(program)
    gl.uniform1i(gl.getUniformLocation(program, 'pq'), Number(hdr.transfer === 'pq'))
    gl.uniform1i(
      gl.getUniformLocation(program, 'gamut'),
      hdr.primaries === 'bt2020' ? 1 : hdr.primaries === 'p3' ? 2 : 0,
    )
    gl.uniform1i(gl.getUniformLocation(program, 'turn'), rotation / 90)
    gl.uniform1i(gl.getUniformLocation(program, 'flip'), Number(flip))
    this.texture = gl.createTexture()!
    gl.bindTexture(gl.TEXTURE_2D, this.texture)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE)
  }
  draw(frame: VideoFrame) {
    const gl = this.gl
    if (gl.isContextLost()) throw new Error('Lost the HDR graphics context.')
    gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, frame)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    // Check the first import without a synchronous GPU error query every frame.
    if (this.first && gl.getError() !== gl.NO_ERROR) throw new Error('HDR texture upload failed.')
    this.first = false
  }
  close() {
    this.gl.deleteTexture(this.texture)
    this.gl.deleteProgram(this.program)
  }
}
