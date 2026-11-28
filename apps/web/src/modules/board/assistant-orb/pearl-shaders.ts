/** 珠光纹理与高光在圆内移动，轮廓遮罩只取决于半径。 */
export const VERTEX_SHADER = `
      attribute vec2 a_position;
      varying vec2 v_uv;
      void main() {
        v_uv = a_position * 0.5 + 0.5;
        gl_Position = vec4(a_position, 0.0, 1.0);
      }
    `;

export const FRAGMENT_SHADER = `
      precision highp float;
      varying vec2 v_uv;
      uniform sampler2D u_source;
      uniform float u_time;
      uniform float u_pixels;
      uniform vec2 u_pointer;
      vec3 source(vec2 p) {
        return texture2D(u_source, vec2(0.4952, 0.4972) + vec2(p.x, -p.y) * 0.375).rgb;
      }
      void main() {
        vec2 p = (v_uv * 2.0 - 1.0) * 1.111111;
        float r = length(p);
        float aa = 2.1 / u_pixels;
        float alpha = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, r);
        if (alpha < 0.001) { gl_FragColor = vec4(0.0); return; }
        float t = u_time;
        float inner = pow(max(0.0, 1.0 - r*r), 1.35);
        vec2 flow = vec2(
          sin(p.y * 2.0 + t * 0.36 + 0.45 * sin(p.x * 1.7 - t * 0.22)),
          cos(p.x * 1.8 - t * 0.30 + 0.4 * sin(p.y * 1.4 + t * 0.24))
        );
        vec2 moving = p + 0.30 * inner * flow;
        vec3 color = source(moving);
        vec2 blueCenter = vec2(-0.22 + 0.37 * sin(t * 0.28), 0.22 + 0.29 * cos(t * 0.23));
        vec2 violetCenter = vec2(0.27 + 0.34 * cos(t * 0.26), -0.24 + 0.31 * sin(t * 0.31));
        float blue = exp(-2.8 * dot(p - blueCenter, p - blueCenter));
        float violet = exp(-3.0 * dot(p - violetCenter, p - violetCenter));
        color = mix(color, vec3(0.78, 0.91, 0.99), 0.22 * blue * inner);
        color = mix(color, vec3(0.88, 0.81, 0.98), 0.22 * violet * inner);
        vec2 highlightCenter = vec2(-0.28 + 0.24 * sin(t * 0.43), 0.36 + 0.24 * cos(t * 0.35));
        highlightCenter += u_pointer * 0.07;
        vec2 h = (p - highlightCenter) / vec2(0.53, 0.36);
        float shine = exp(-1.7 * dot(h,h));
        color = mix(color, vec3(0.985, 0.997, 1.0), shine * 0.32);
        float rim = pow(clamp(r, 0.0, 1.0), 9.0);
        color *= 1.0 - 0.018 * rim;
        gl_FragColor = vec4(color * alpha, alpha);
      }
    `;
