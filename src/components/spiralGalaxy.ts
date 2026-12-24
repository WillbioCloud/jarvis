// Coordenadas do disco em unidades do raio. A poeira e os nós usam a mesma curva.
export const ARM_COUNT = 3;
export const DISC_HEIGHT = 0.61;
const tilt = -0.16;
const cos = Math.cos(tilt), sin = Math.sin(tilt);

export function spiralPoint(arm: number, distance: number, offset = 0) {
  const angle = arm * 2 * Math.PI / ARM_COUNT + 6.35 * Math.log(3 / (1 + 2 * distance)) + 0.12;
  const x = Math.cos(angle) * (distance + offset);
  const y = Math.sin(angle) * (distance + offset) * DISC_HEIGHT;
  return {x: x * cos - y * sin, y: x * sin + y * cos};
}

// Textura estática compartilhada. Nenhum ponto decorativo participa do grafo ou dos cliques.
let texture: HTMLCanvasElement | undefined;
function galaxyTexture() {
  if (texture) return texture;
  const canvas = document.createElement('canvas');
  const unit = 600;
  canvas.width = 1500;
  canvas.height = 1080;
  const ctx = canvas.getContext('2d')!;
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.globalCompositeOperation = 'lighter';
  let seed = 529;
  const random = () => {
    seed = Math.imul(1664525, seed) + 1013904223 >>> 0;
    return seed / 4294967296;
  };
  const scatter = () => random() + random() + random() - 1.5;
  const cloud = (x: number, y: number, radius: number, color: string, alpha: number) => {
    const glow = ctx.createRadialGradient(x,y,0,x,y,radius);
    glow.addColorStop(0,color);
    glow.addColorStop(1,'transparent');
    ctx.globalAlpha = alpha;
    ctx.fillStyle = glow;
    ctx.fillRect(x-radius,y-radius,2*radius,2*radius);
  };

  ctx.save();
  ctx.rotate(tilt);
  ctx.scale(1,DISC_HEIGHT);
  cloud(0,0,unit*1.05,'#523690',0.38);
  cloud(0,0,unit*0.54,'#d2589f',0.3);
  cloud(0,0,unit*0.28,'#ff9766',0.68);
  cloud(0,0,unit*0.13,'#ffe5b2',0.93);
  ctx.restore();
  cloud(0,0,unit*0.064,'#fff3ce',1);

  // Estrelas distantes, bem menores e menos luminosas que as memórias clicáveis.
  for (let i=0;i<2100;i++) {
    const x = (random()-0.5)*canvas.width, y = (random()-0.5)*canvas.height;
    const edge = Math.min(1, (canvas.width/2-Math.abs(x))/90, (canvas.height/2-Math.abs(y))/90);
    const size = 0.6 + random()**6*1.7;
    ctx.fillStyle = '#accaff';
    ctx.globalAlpha = random()*0.64*edge;
    ctx.fillRect(x,y,size,size);
    if (i%64===0) cloud(x,y,7,'#91acff',0.23*edge);
  }
  for (let arm = 0; arm < ARM_COUNT; arm++) {
    // Cada filamento acompanha o braço com uma ondulação própria.
    for (let strand = 0; strand < 8; strand++) {
      const phase = random() * 6.28;
      const drift = (strand%2 ? -1 : 1) * (0.012*strand + scatter()*0.015);
      const color = ['#a48cff','#719dff','#bc6dff','#fc86be'][strand % 4];
      for (let i = 0; i < 1100; i++) {
        const r = 0.05 + random() * 1.09;
        const spread = 0.42 + r;
        const wave = Math.sin(17*r+phase) * 0.017 + Math.cos(45*r+phase) * 0.009;
        const point = spiralPoint(arm,r,(drift + wave + scatter()*0.035)*spread);
        const x = point.x * unit, y = point.y * unit;
        const fade = Math.min(1,(1.14-r)*4) * (0.7 + 0.3*Math.sin(r*29 + phase));
        if (i % 9 === 0) {
          cloud(x,y,8 + 38*random()*spread, r < 0.29 ? '#fc927d' : color, fade*0.094);
        }
        ctx.globalAlpha = fade * random() * 0.65;
        ctx.fillStyle = random() < 0.23 ? '#fff4ed' : color;
        const size = 0.45 + random()*1.6;
        ctx.fillRect(x,y,size,size);
      }
    }
    // Condensações de poeira ao longo da linha central de cada braço.
    for (let i=0;i<135;i++) {
      const r = 0.1 + random()*0.96;
      const p = spiralPoint(arm,r,scatter()*0.056);
      const x = p.x*unit, y = p.y*unit;
      const spread = random()*17+9;
      const color = r < 0.32 ? '#ffb4a2' : random()<0.65 ? '#739dff' : '#d58cff';
      cloud(x,y,spread*1.8,color,0.13);
      for (let j=0; j<45; j++) {
        ctx.fillStyle = j%3===0 ? color : '#d9dbff';
        ctx.globalAlpha = 0.08+random()*0.56;
        ctx.fillRect(x+scatter()*spread,y+scatter()*spread*DISC_HEIGHT,1.4,1.4);
      }
    }
  }
  texture = canvas;
  return canvas;
}

export function drawGalaxy(ctx: CanvasRenderingContext2D, x: number, y: number, radius: number) {
  ctx.drawImage(galaxyTexture(), x-radius*1.25, y-radius*0.9, radius*2.5, radius*1.8);
}
