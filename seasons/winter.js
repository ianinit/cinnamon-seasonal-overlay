'use strict';

const Cairo = imports.cairo;

const CELL_SIZE = 4;
const MAX_WINDOW_DEPTH = 14;
const MAX_BOTTOM_DEPTH = 18;
const MAX_SCATTER_PER_WINDOW = 60;
const MAX_SCATTER_TOTAL = 240;

/**
 * Winter renderer: soft falling snow with sine-wave wind drift, 1D heightmap
 * accumulation on visible window top edges and monitor bottom edges, and
 * scattering when windows move, resize, minimize, or close.
 */
class WinterRenderer {
    constructor(width, height, options) {
        this.width = Math.max(1, width);
        this.height = Math.max(1, height);
        this.options = Object.assign({
            opacity: 0.5,
            density: 0.45,
            windowInteraction: true
        }, options);

        this.flakes = [];
        this.scatter = [];
        this.time = 0;

        // Map<windowId, { id, x, y, width, heights: Float32Array }>
        this.windowBanks = new Map();
        // Array of active visible surfaces from last update (for clipping bank draws)
        this._lastSurfaces = [];
        // Bottom-of-screen heightmap
        this.bottomHeights = new Float32Array(Math.ceil(this.width / CELL_SIZE) + 1);
        this._lastBottomBounds = [{ x: 0, x2: this.width, y: this.height }];

        this._syncFlakeCount();
    }

    _targetCount() {
        const areaFactor = Math.max(0.5, (this.width * this.height) / (1920 * 1080));
        return Math.round((45 + this.options.density * 140) * areaFactor);
    }

    _createFlake(randomY) {
        // Mix of tiny distant snow specks and larger detailed 6-point crystal flakes
        const isCrystal = Math.random() < 0.62;
        const radius = isCrystal
            ? (3.2 + Math.random() * 3.4)
            : (1.2 + Math.random() * 1.4);
        const speedY = isCrystal
            ? (24 + radius * 7 + Math.random() * 14)
            : (18 + radius * 12 + Math.random() * 12);
        return {
            x: Math.random() * this.width,
            y: randomY ? Math.random() * this.height : -radius - Math.random() * 40,
            radius,
            isCrystal,
            variant: Math.floor(Math.random() * 3),
            rot: Math.random() * Math.PI * 2,
            rotSpeed: (Math.random() - 0.5) * 0.85,
            speedY,
            windAmp: 8 + Math.random() * 18,
            windFreq: 0.4 + Math.random() * 0.9,
            phase: Math.random() * Math.PI * 2,
            alpha: isCrystal ? (0.55 + Math.random() * 0.42) : (0.35 + Math.random() * 0.4),
            passThrough: Math.random() < 0.42
        };
    }

    _syncFlakeCount() {
        const target = this._targetCount();
        while (this.flakes.length < target) {
            this.flakes.push(this._createFlake(true));
        }
        if (this.flakes.length > target) {
            this.flakes.length = target;
        }
    }

    _getOrCreateWindowBank(surface) {
        let bank = this.windowBanks.get(surface.id);
        const cells = Math.max(1, Math.ceil(surface.fullWidth / CELL_SIZE));
        if (!bank || bank.heights.length !== cells || Math.abs(bank.x - surface.fullX) > 1 || Math.abs(bank.y - surface.y) > 1) {
            bank = {
                id: surface.id,
                x: surface.fullX,
                y: surface.y,
                width: surface.fullWidth,
                heights: new Float32Array(cells)
            };
            this.windowBanks.set(surface.id, bank);
        }
        return bank;
    }

    _depositSnow(heights, index, amount, maxDepth) {
        if (index < 0 || index >= heights.length) {
            return;
        }
        heights[index] = Math.min(maxDepth, heights[index] + amount);
        if (index > 0) {
            heights[index - 1] = Math.min(maxDepth, heights[index - 1] + amount * 0.45);
        }
        if (index + 1 < heights.length) {
            heights[index + 1] = Math.min(maxDepth, heights[index + 1] + amount * 0.45);
        }
    }

    _findBottomY(x, bottomBounds) {
        for (let i = 0; i < bottomBounds.length; i++) {
            const b = bottomBounds[i];
            if (x >= b.x && x < b.x2) {
                return b.y;
            }
        }
        return this.height;
    }

    _scatterBank(bank, reason, oldRect, newRect) {
        if (!bank) {
            return;
        }
        const cells = bank.heights.length;
        const candidates = [];
        for (let i = 0; i < cells; i++) {
            if (bank.heights[i] > 0.6) {
                candidates.push(i);
            }
        }
        if (candidates.length === 0) {
            return;
        }

        const isMove = reason === 'position-changed' && oldRect && newRect;
        const dx = isMove ? (newRect.x - oldRect.x) : 0;
        const dy = isMove ? (newRect.y - oldRect.y) : 0;

        const step = Math.max(1, Math.floor(candidates.length / MAX_SCATTER_PER_WINDOW));
        for (let k = 0; k < candidates.length && this.scatter.length < MAX_SCATTER_TOTAL; k += step) {
            const idx = candidates[k];
            const h = bank.heights[idx];
            const px = bank.x + idx * CELL_SIZE + Math.random() * CELL_SIZE;
            const py = bank.y - Math.random() * h;

            let vx;
            let vy;
            if (isMove) {
                // Lag behind horizontal drag and spill off downward
                const clampedDx = Math.max(-45, Math.min(45, dx));
                const clampedDy = Math.max(-30, Math.min(30, dy));
                vx = -clampedDx * 2.4 + (Math.random() - 0.5) * 35;
                vy = clampedDy < 0
                    ? clampedDy * 1.4 - Math.random() * 20
                    : 10 + Math.random() * 38;
            } else {
                vx = (Math.random() - 0.5) * 70;
                vy = -18 - Math.random() * 40;
            }

            this.scatter.push({
                x: px,
                y: py,
                vx,
                vy,
                radius: 1.4 + Math.min(3.0, h * 0.32) + Math.random() * 0.9,
                amount: Math.min(1.6, Math.max(0.45, h * 0.18)),
                sourceWindowId: bank.id,
                ignoreWindowTimer: isMove ? 0.14 : 0.0,
                life: 3.5 + Math.random() * 2.0,
                maxLife: 5.5
            });
        }
    }

    resize(width, height) {
        const nextW = Math.max(1, width);
        const nextH = Math.max(1, height);
        if (nextW === this.width && nextH === this.height) {
            return;
        }
        const scaleX = nextW / this.width;
        const scaleY = nextH / this.height;
        this.width = nextW;
        this.height = nextH;

        for (let i = 0; i < this.flakes.length; i++) {
            this.flakes[i].x *= scaleX;
            this.flakes[i].y *= scaleY;
        }

        this.bottomHeights = new Float32Array(Math.ceil(this.width / CELL_SIZE) + 1);
        this.windowBanks.clear();
        this._syncFlakeCount();
    }

    updateOptions(options) {
        const prevInteraction = this.options.windowInteraction;
        Object.assign(this.options, options);
        if (prevInteraction && !this.options.windowInteraction) {
            this.windowBanks.clear();
            this._lastSurfaces = [];
        }
        this._syncFlakeCount();
    }

    onWindowChanged(windowId, reason, oldRect, newRect) {
        const bank = this.windowBanks.get(windowId);
        if (bank) {
            this._scatterBank(bank, reason, oldRect, newRect);
            this.windowBanks.delete(windowId);
        }
    }

    onWorkspaceChanged() {
        this.windowBanks.clear();
        this._lastSurfaces = [];
    }

    update(dt, windowSurfaces, bottomBounds) {
        this.time += dt;

        const surfaces = this.options.windowInteraction ? (windowSurfaces || []) : [];
        const bounds = (bottomBounds && bottomBounds.length > 0)
            ? bottomBounds
            : [{ x: 0, x2: this.width, y: this.height }];

        this._lastSurfaces = surfaces;
        this._lastBottomBounds = bounds;

        // Prune banks for windows that are no longer visible on this workspace
        if (surfaces.length === 0) {
            if (this.windowBanks.size > 0) {
                this.windowBanks.clear();
            }
        } else {
            const visibleIds = new Set();
            for (let i = 0; i < surfaces.length; i++) {
                visibleIds.add(surfaces[i].id);
            }
            for (const id of Array.from(this.windowBanks.keys())) {
                if (!visibleIds.has(id)) {
                    this.windowBanks.delete(id);
                }
            }
        }

        // Update falling flakes
        for (let i = 0; i < this.flakes.length; i++) {
            const f = this.flakes[i];
            const prevY = f.y;
            const driftX = Math.sin(this.time * f.windFreq + f.phase) * f.windAmp;
            f.x += driftX * dt;
            f.y += f.speedY * dt;
            if (f.isCrystal) {
                f.rot += f.rotSpeed * dt;
            }

            if (f.x < -10) {
                f.x = this.width + 10;
            } else if (f.x > this.width + 10) {
                f.x = -10;
            }

            let landed = false;

            // Check window top surfaces (ordered top-to-bottom)
            if (!f.passThrough && surfaces.length > 0) {
                for (let s = 0; s < surfaces.length; s++) {
                    const surf = surfaces[s];
                    if (f.x >= surf.x && f.x <= surf.x2) {
                        const bank = this.windowBanks.get(surf.id);
                        const idx = Math.floor((f.x - surf.fullX) / CELL_SIZE);
                        const currentH = (bank && idx >= 0 && idx < bank.heights.length) ? bank.heights[idx] : 0;
                        const hitY = surf.y - currentH * 0.65;

                        if (prevY <= surf.y + 2 && f.y >= hitY) {
                            const targetBank = this._getOrCreateWindowBank(surf);
                            this._depositSnow(targetBank.heights, idx, 0.55 + f.radius * 0.25, MAX_WINDOW_DEPTH);
                            this.flakes[i] = this._createFlake(false);
                            landed = true;
                            break;
                        }
                    }
                }
            }

            if (landed) {
                continue;
            }

            // Check monitor bottom edge
            const bottomY = this._findBottomY(f.x, bounds);
            const bIdx = Math.floor(f.x / CELL_SIZE);
            const bH = (bIdx >= 0 && bIdx < this.bottomHeights.length) ? this.bottomHeights[bIdx] : 0;
            if (f.y + f.radius >= bottomY - bH * 0.65) {
                this._depositSnow(this.bottomHeights, bIdx, 0.45 + f.radius * 0.2, MAX_BOTTOM_DEPTH);
                this.flakes[i] = this._createFlake(false);
            }
        }

        // Update falling/scattered snow clumps (re-accumulates on lower windows or bottom)
        for (let i = this.scatter.length - 1; i >= 0; i--) {
            const p = this.scatter[i];
            const prevY = p.y;
            p.vy = Math.min(360, p.vy + 320 * dt); // gravity
            p.vx *= Math.max(0, 1 - dt * 1.6);    // air drag
            p.x += p.vx * dt;
            p.y += p.vy * dt;
            p.life -= dt;
            if (p.ignoreWindowTimer > 0) {
                p.ignoreWindowTimer -= dt;
            }

            if (p.life <= 0 || p.y > this.height + 20) {
                this.scatter.splice(i, 1);
                continue;
            }

            let landed = false;
            if (p.vy > 0 && surfaces.length > 0) {
                for (let s = 0; s < surfaces.length; s++) {
                    const surf = surfaces[s];
                    if (p.ignoreWindowTimer > 0 && surf.id === p.sourceWindowId) {
                        continue;
                    }
                    if (p.x >= surf.x && p.x <= surf.x2) {
                        const bank = this.windowBanks.get(surf.id);
                        const idx = Math.floor((p.x - surf.fullX) / CELL_SIZE);
                        const currentH = (bank && idx >= 0 && idx < bank.heights.length) ? bank.heights[idx] : 0;
                        const hitY = surf.y - currentH * 0.65;
                        if (prevY <= surf.y + 4 && p.y >= hitY) {
                            const targetBank = this._getOrCreateWindowBank(surf);
                            this._depositSnow(targetBank.heights, idx, p.amount, MAX_WINDOW_DEPTH);
                            this.scatter.splice(i, 1);
                            landed = true;
                            break;
                        }
                    }
                }
            }

            if (landed) {
                continue;
            }

            if (p.vy > 0) {
                const bottomY = this._findBottomY(p.x, bounds);
                const bIdx = Math.floor(p.x / CELL_SIZE);
                const bH = (bIdx >= 0 && bIdx < this.bottomHeights.length) ? this.bottomHeights[bIdx] : 0;
                if (p.y + p.radius >= bottomY - bH * 0.65) {
                    this._depositSnow(this.bottomHeights, bIdx, p.amount, MAX_BOTTOM_DEPTH);
                    this.scatter.splice(i, 1);
                }
            }
        }
    }

    _drawBankSegment(cr, baseY, startX, heights, offsetCells, count, alpha) {
        if (count < 2) {
            return;
        }
        let hasSnow = false;
        for (let i = 0; i < count; i++) {
            if (heights[offsetCells + i] > 0.35) {
                hasSnow = true;
                break;
            }
        }
        if (!hasSnow) {
            return;
        }

        cr.newPath();
        cr.moveTo(startX, baseY + 1);
        for (let i = 0; i < count; i++) {
            const h = heights[offsetCells + i];
            const px = startX + i * CELL_SIZE;
            cr.lineTo(px, baseY - h);
        }
        cr.lineTo(startX + (count - 1) * CELL_SIZE, baseY + 1);
        cr.closePath();
        cr.setSourceRGBA(0.94, 0.97, 1.0, alpha);
        cr.fill();
    }

    _drawCrystalFlake(cr, f, alpha) {
        const r = f.radius;
        const step = Math.PI / 3; // 60 deg

        cr.save();
        cr.translate(f.x, f.y);
        cr.rotate(f.rot);
        cr.setSourceRGBA(0.95, 0.98, 1.0, alpha);
        cr.setLineCap(Cairo.LineCap.ROUND);
        cr.setLineWidth(Math.max(0.65, r * 0.19));

        cr.newPath();
        for (let i = 0; i < 6; i++) {
            const angle = i * step;
            const ca = Math.cos(angle);
            const sa = Math.sin(angle);

            // Main radial arm
            cr.moveTo(0, 0);
            cr.lineTo(ca * r, sa * r);

            if (f.variant === 0 || f.variant === 1) {
                // Primary V-barb pair along each arm
                const bDist = r * 0.56;
                const bLen = r * 0.34;
                const bx = ca * bDist;
                const by = sa * bDist;

                const a1 = angle + 0.72;
                const a2 = angle - 0.72;
                cr.moveTo(bx, by);
                cr.lineTo(bx + Math.cos(a1) * bLen, by + Math.sin(a1) * bLen);
                cr.moveTo(bx, by);
                cr.lineTo(bx + Math.cos(a2) * bLen, by + Math.sin(a2) * bLen);

                if (f.variant === 1 && r >= 4.4) {
                    // Secondary smaller tip barb for larger crystals
                    const b2Dist = r * 0.78;
                    const b2Len = r * 0.2;
                    const b2x = ca * b2Dist;
                    const b2y = sa * b2Dist;
                    cr.moveTo(b2x, b2y);
                    cr.lineTo(b2x + Math.cos(a1) * b2Len, b2y + Math.sin(a1) * b2Len);
                    cr.moveTo(b2x, b2y);
                    cr.lineTo(b2x + Math.cos(a2) * b2Len, b2y + Math.sin(a2) * b2Len);
                }
            }
        }
        cr.stroke();

        // Subtle inner hexagon on variant 1 or center dot on variant 2
        if (f.variant === 1) {
            const hr = r * 0.3;
            cr.newPath();
            for (let i = 0; i < 6; i++) {
                const a = i * step;
                const hx = Math.cos(a) * hr;
                const hy = Math.sin(a) * hr;
                if (i === 0) {
                    cr.moveTo(hx, hy);
                } else {
                    cr.lineTo(hx, hy);
                }
            }
            cr.closePath();
            cr.setLineWidth(Math.max(0.55, r * 0.14));
            cr.stroke();
        } else if (f.variant === 2) {
            cr.arc(0, 0, Math.max(0.8, r * 0.2), 0, Math.PI * 2);
            cr.fill();
        }

        cr.restore();
    }

    draw(cr) {
        const baseOpacity = this.options.opacity;
        if (baseOpacity <= 0) {
            return;
        }

        const twoPi = Math.PI * 2;

        // Draw accumulated window-top snow banks clipped to currently visible segments
        if (this.options.windowInteraction && this._lastSurfaces.length > 0) {
            const bankAlpha = Math.min(0.88, baseOpacity * 1.15);
            for (let s = 0; s < this._lastSurfaces.length; s++) {
                const surf = this._lastSurfaces[s];
                const bank = this.windowBanks.get(surf.id);
                if (!bank) {
                    continue;
                }
                const startCell = Math.max(0, Math.floor((surf.x - bank.x) / CELL_SIZE));
                const endCell = Math.min(bank.heights.length, Math.ceil((surf.x2 - bank.x) / CELL_SIZE));
                const count = endCell - startCell;
                if (count >= 2) {
                    this._drawBankSegment(
                        cr,
                        surf.y,
                        bank.x + startCell * CELL_SIZE,
                        bank.heights,
                        startCell,
                        count,
                        bankAlpha
                    );
                }
            }
        }

        // Draw bottom-of-screen snow banks per monitor
        const bottomAlpha = Math.min(0.85, baseOpacity * 1.1);
        for (let i = 0; i < this._lastBottomBounds.length; i++) {
            const b = this._lastBottomBounds[i];
            const startCell = Math.max(0, Math.floor(b.x / CELL_SIZE));
            const endCell = Math.min(this.bottomHeights.length, Math.ceil(b.x2 / CELL_SIZE));
            const count = endCell - startCell;
            if (count >= 2) {
                this._drawBankSegment(cr, b.y, startCell * CELL_SIZE, this.bottomHeights, startCell, count, bottomAlpha);
            }
        }

        // Draw falling snow flakes
        for (let i = 0; i < this.flakes.length; i++) {
            const f = this.flakes[i];
            const alpha = f.alpha * baseOpacity;
            if (f.isCrystal) {
                this._drawCrystalFlake(cr, f, alpha);
            } else {
                cr.setSourceRGBA(0.95, 0.97, 1.0, alpha);
                cr.arc(f.x, f.y, f.radius, 0, twoPi);
                cr.fill();
            }
        }

        // Draw scatter burst flakes
        for (let i = 0; i < this.scatter.length; i++) {
            const p = this.scatter[i];
            const fade = Math.max(0, Math.min(1, p.life / 0.8));
            cr.setSourceRGBA(0.95, 0.98, 1.0, fade * baseOpacity);
            cr.arc(p.x, p.y, p.radius, 0, twoPi);
            cr.fill();
        }
    }

    clear() {
        this.flakes = [];
        this.scatter = [];
        this.windowBanks.clear();
        this._lastSurfaces = [];
        this.bottomHeights.fill(0);
    }
}

module.exports = { WinterRenderer };
