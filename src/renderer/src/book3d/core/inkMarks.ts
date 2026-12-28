import type { EpubAnnotationStyle } from '../../global';
import type { ThemeMode } from '../types/book';

export type InkStyle = EpubAnnotationStyle | 'match' | 'active-match';

const ON_PAPER: Record<InkStyle, string> = {
  yellow: '#ffdc4a',
  green: '#a3e096',
  blue: '#9bcbf8',
  pink: '#f8abd0',
  'red-underline': '#d63f37',
  match: '#ffe58a',
  'active-match': '#ff9d3c'
};
/** Under light letters on a dark page: deep enough to keep them readable. */
const ON_DARK: Record<InkStyle, string> = {
  yellow: '#776216',
  green: '#2e6a44',
  blue: '#2b5d84',
  pink: '#7c3c5e',
  'red-underline': '#ff6b60',
  match: '#5a5230',
  'active-match': '#a5581a'
};

export function inkColor(style: InkStyle, theme: ThemeMode = 'light'): string {
  return (theme === 'dark' ? ON_DARK : ON_PAPER)[style];
}

/**
 * One line of felt-tip ink: the slanted ends of a chisel tip, edges that are not quite straight,
 * and more ink along the rims. Drawn under the text, or over it with `multiply`.
 */
export function drawFeltMark(ctx: CanvasRenderingContext2D, x: number, y: number, width: number, height: number, color: string): void {
  const slant = Math.min(height * 0.13, width * 0.1);
  const ink = ctx.createLinearGradient(0, y, 0, y + height);
  const alpha = (value: number) => color + Math.round(value * 255).toString(16).padStart(2, '0');
  ink.addColorStop(0, alpha(0.94));
  ink.addColorStop(0.09, alpha(1));
  ink.addColorStop(0.26, alpha(0.8));
  ink.addColorStop(0.62, alpha(0.88));
  ink.addColorStop(0.9, alpha(0.78));
  ink.addColorStop(1, alpha(0.98));
  ctx.fillStyle = ink;
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.quadraticCurveTo(x + width / 2, y - height * 0.05, x + width + slant, y);
  ctx.lineTo(x + width, y + height);
  ctx.quadraticCurveTo(x + width / 2, y + height * 1.06, x - slant, y + height);
  ctx.fill();
}

/** A line drawn by hand: never quite straight. */
export function drawInkUnderline(ctx: CanvasRenderingContext2D, x: number, y: number, width: number, thickness: number, color: string): void {
  ctx.strokeStyle = color;
  ctx.lineWidth = thickness;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.bezierCurveTo(x + width * 0.32, y + thickness * 0.8, x + width * 0.72, y - thickness * 0.5, x + width, y);
  ctx.stroke();
}
