import { TERRAIN_ORDER, WORLD } from '../core/config.js';

/** Muted night colours, so that links and sensors stay the brightest things on the map. */
export const TERRAIN_COLORS = {
  open: '#17293a',
  farmland: '#2b3527',
  forest: '#10372f',
  mountain: '#3a3b45',
  urban: '#2c2e4e',
  water: '#0b3357',
};

const SCALE = 0.9; // canvas pixels per metre

/** Draws the terrain once into its own canvas: colour, symbols and contour lines. */
export function paintTerrainCanvas(terrain) {
  const canvas = document.createElement('canvas');
  canvas.width = WORLD.width * SCALE;
  canvas.height = WORLD.height * SCALE;
  const ctx = canvas.getContext('2d');
  drawGround(ctx, terrain, canvas);
  ctx.scale(SCALE, SCALE);
  drawSymbols(ctx, terrain);
  drawContours(ctx, terrain);
  return canvas;
}

function drawGround(ctx, terrain, canvas) {
  const small = document.createElement('canvas');
  small.width = terrain.cols;
  small.height = terrain.rows;
  const smallCtx = small.getContext('2d');
  const image = smallCtx.createImageData(terrain.cols, terrain.rows);
  const palette = TERRAIN_ORDER.map((type) => TERRAIN_COLORS[type].match(/\w\w/g).map((part) => parseInt(part, 16)));
  terrain.cells.forEach((type, i) => {
    const shade = 0.9 + terrain.elevation[i] * 0.35;
    palette[type].forEach((value, k) => (image.data[i * 4 + k] = Math.min(255, value * shade)));
    image.data[i * 4 + 3] = 255;
  });
  smallCtx.putImageData(image, 0, 0);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(small, 0, 0, terrain.cols * terrain.cell * SCALE, terrain.rows * terrain.cell * SCALE);
}

function drawSymbols(ctx, terrain) {
  const { cell, cols } = terrain;
  ctx.lineWidth = 1.6;
  ctx.lineCap = 'round';
  terrain.cells.forEach((typeIndex, i) => {
    const c = i % cols;
    const r = Math.floor(i / cols);
    const noise = Math.abs(Math.sin(i * 127.1 + r * 311.7) * 43758.5) % 1;
    const x = (c + 0.2 + noise * 0.6) * cell;
    const y = (r + 0.2 + ((noise * 7) % 1) * 0.6) * cell;
    ctx.beginPath();
    switch (TERRAIN_ORDER[typeIndex]) {
      case 'forest':
        if (noise > 0.55) return;
        ctx.strokeStyle = 'rgba(94, 184, 146, 0.34)';
        ctx.moveTo(x - 5, y + 5);
        ctx.lineTo(x, y - 6);
        ctx.lineTo(x + 5, y + 5);
        break;
      case 'mountain':
        if (noise > 0.4) return;
        ctx.strokeStyle = 'rgba(206, 210, 224, 0.26)';
        ctx.moveTo(x - 9, y + 6);
        ctx.lineTo(x, y - 8);
        ctx.lineTo(x + 9, y + 6);
        ctx.moveTo(x, y - 8);
        ctx.lineTo(x + 2, y + 2);
        break;
      case 'urban':
        if (noise > 0.55) return;
        ctx.strokeStyle = 'rgba(160, 165, 232, 0.3)';
        ctx.rect(x - 5, y - 4, 6 + noise * 9, 6 + noise * 6);
        break;
      case 'farmland':
        if ((c + r) % 3) return;
        ctx.strokeStyle = 'rgba(182, 190, 120, 0.2)';
        ctx.moveTo(c * cell + 2, r * cell + 18);
        ctx.lineTo(c * cell + 18, r * cell + 2);
        break;
      case 'water':
        if (noise > 0.3) return;
        ctx.strokeStyle = 'rgba(110, 178, 238, 0.32)';
        ctx.moveTo(x - 8, y);
        ctx.quadraticCurveTo(x - 4, y - 5, x, y);
        ctx.quadraticCurveTo(x + 4, y + 5, x + 8, y);
        break;
      default:
        return;
    }
    ctx.stroke();
  });
}

/** Marching squares over the height field. */
function drawContours(ctx, { elevation, cols, rows, cell }) {
  for (let level = 0.14, n = 0; level < 1.2; level += 0.06, n++) {
    const major = n % 4 === 0;
    ctx.strokeStyle = major ? 'rgba(160, 190, 220, 0.2)' : 'rgba(160, 190, 220, 0.1)';
    ctx.lineWidth = major ? 1.6 : 1.1;
    ctx.beginPath();
    traceLevel(ctx, elevation, cols, rows, cell, level);
    ctx.stroke();
  }
}

/** Adds the line where `field` crosses `level` to the current path. */
export function traceLevel(ctx, field, cols, rows, cell, level) {
  const mid = (i) => (i + 0.5) * cell;
  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < cols - 1; c++) {
      const [a, b, d, e] = [field[r * cols + c], field[r * cols + c + 1], field[(r + 1) * cols + c + 1], field[(r + 1) * cols + c]];
      const crossings = [];
      const cross = (v1, v2, x1, y1, x2, y2) => {
        if (v1 > level === v2 > level) return;
        const t = Math.min(1, Math.max(0, (level - v1) / (v2 - v1)));
        crossings.push([x1 + (x2 - x1) * t, y1 + (y2 - y1) * t]);
      };
      cross(a, b, mid(c), mid(r), mid(c + 1), mid(r));
      cross(b, d, mid(c + 1), mid(r), mid(c + 1), mid(r + 1));
      cross(d, e, mid(c + 1), mid(r + 1), mid(c), mid(r + 1));
      cross(e, a, mid(c), mid(r + 1), mid(c), mid(r));
      for (let i = 0; i + 1 < crossings.length; i += 2) {
        ctx.moveTo(...crossings[i]);
        ctx.lineTo(...crossings[i + 1]);
      }
    }
  }
}
