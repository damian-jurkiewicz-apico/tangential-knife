import { test, expect } from '@playwright/test';
import { readFileSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const sketchDxf = readFileSync(resolve(__dirname, '../../Sketch1.dxf'), 'utf-8');

test.describe('Unified Tangential Knife Suite E2E (DXF CAM + Shape Generator + CPS Postprocessor)', () => {
    test('DXF CAM Editor loads Sketch1.dxf, supports curve/segment depth toggle, CPS params, and generates .nc into 3D Visualizer', async ({ page }) => {
        const errors = [];
        page.on('pageerror', (err) => errors.push(err.message));
        page.on('console', (msg) => {
            if (msg.type() === 'error') errors.push(msg.text());
        });

        await page.addInitScript((dxfContent) => {
            window.showOpenFilePicker = async () => [
                {
                    getFile: async () => ({
                        name: 'Sketch1.dxf',
                        text: async () => dxfContent,
                    }),
                },
            ];
        }, sketchDxf);

        await page.goto('/');

        // Switch to DXF CAM Editor tab
        await page.click('#workspace-tabs button[data-workspace="dxf-cam"]');
        await expect(page.locator('#workspace-dxf-cam')).toHaveClass(/active/);

        // Verify all 20+ CPS postprocessor inputs are rendered
        const ppInputs = page.locator('#dxf-pp-container [data-pp-key]');
        expect(await ppInputs.count()).toBeGreaterThanOrEqual(21);

        // Load Sketch1.dxf
        await page.click('#dxf-load-btn');
        await expect(page.locator('#dxf-file-meta')).toContainText('Sketch1.dxf');
        await expect(page.locator('#dxf-file-meta')).toContainText('Curves: 2');
        await expect(page.locator('#dxf-file-meta')).toContainText('Segments: 6');

        // Verify 2D DXF canvas has real dimensions
        const canvasBox = await page.locator('#dxf-canvas').boundingBox();
        expect(canvasBox.width).toBeGreaterThan(300);
        expect(canvasBox.height).toBeGreaterThan(200);

        // Curve mode (default): select Curve 2 (Circle 2) and override depth to 8 mm (Z = 8.000 mm)
        await page.locator('.curve-item[data-curve-id="curve-2"] .curve-row').click();
        await expect(page.locator('#dxf-selection-inspector')).toContainText('Circle 2');
        await page.fill('#dxf-selected-depth', '8');
        await page.locator('#dxf-selected-depth').dispatchEvent('input');
        await expect(page.locator('#dxf-selected-z-val')).toHaveText('Z = 8.000 mm');

        // Toggle to Single Segment mode, select Curve 1 -> Segment #2 and set depth to 6 mm (Z = 10.000 mm)
        await page.click('#dxf-selection-mode button[data-dxf-mode="segment"]');
        await expect(page.locator('#dxf-selection-mode button[data-dxf-mode="segment"]')).toHaveClass(/active/);

        // Expand Curve 1 and click its 2nd segment
        await page.locator('.curve-item[data-curve-id="curve-1"] .curve-expand-btn').click();
        await page.locator('.segment-row[data-segment-id="curve-1-seg-2"]').click();
        await expect(page.locator('#dxf-selection-inspector')).toContainText('Segment #2');

        await page.fill('#dxf-selected-depth', '6');
        await page.locator('#dxf-selected-depth').dispatchEvent('input');
        await expect(page.locator('#dxf-selected-z-val')).toHaveText('Z = 10.000 mm');
        await expect(page.locator('.curve-item[data-curve-id="curve-1"] .depth-pill').first()).toHaveText('MIXED');

        // Align workpiece to margin (40,40)
        await page.click('#dxf-align-margin-btn');

        // Download .nc directly from DXF CAM
        const downloadPromise = page.waitForEvent('download');
        await page.click('#dxf-download-nc-btn');
        const download = await downloadPromise;
        expect(download.suggestedFilename()).toBe('Sketch1-plc.nc');
        const ncContent = readFileSync(await download.path(), 'utf-8');
        expect(ncContent).toContain('(PLC_PREVIEW_BEGIN 256x512 1BPP HEX)');
        expect(ncContent).toContain('(Sketch1)');
        expect(ncContent).toContain('G03');
        expect(ncContent).toContain('Z0');
        expect(ncContent).toContain('Z8');
        expect(ncContent).toContain('Z10');
        expect(ncContent).toContain('M02');

        // Generate & Preview in 3D -> automatically activates Visualizer and renders toolpath
        await page.click('#dxf-generate-preview-btn');
        await expect(page.locator('#workspace-visualizer')).toHaveClass(/active/);
        await expect(page.locator('#gcode-text')).toHaveValue(/\(Sketch1\)/);
        await expect(page.locator('#gcode-text')).toHaveValue(/G03/);
        const rotations = Number(await page.locator('#stat-rotations').innerText());
        expect(rotations).toBeGreaterThan(0);

        expect(errors).toEqual([]);
    });

    test('Shape Generator previews 2D/3D shapes, applies presets, exports .nc directly, and transfers to DXF CAM & 3D Visualizer', async ({ page }) => {
        const errors = [];
        page.on('pageerror', (err) => errors.push(err.message));
        page.on('console', (msg) => {
            if (msg.type() === 'error') errors.push(msg.text());
        });

        await page.goto('/');

        // Switch to Shape Generator
        await page.click('#workspace-tabs button[data-workspace="generator"]');
        await expect(page.locator('#workspace-generator')).toHaveClass(/active/);

        // Verify 2D SVG preview, 3D canvas, and 6 preset cards
        await expect(page.locator('#gen-preview-2d svg path')).toBeVisible();
        const canvas3DBox = await page.locator('#gen-canvas-3d').boundingBox();
        expect(canvas3DBox.width).toBeGreaterThan(200);
        expect(canvas3DBox.height).toBeGreaterThan(200);
        expect(await page.locator('#gen-presets-grid .preset-card').count()).toBe(6);

        // Switch to Parallelograms and click Capsule preset
        await page.click('#gen-shape-tabs button[data-gen-tab="rect"]');
        await page.click('.preset-card[data-preset-name="Capsule"]');
        await expect(page.locator('#gen-dims-label')).toContainText('250.0 × 80.0 mm');

        // Switch to Ellipses and click Pill preset
        await page.click('#gen-shape-tabs button[data-gen-tab="ellipse"]');
        await page.click('.preset-card[data-preset-name="Pill"]');
        await expect(page.locator('#gen-segs-label')).toContainText('4 segs (2L / 2A)');

        // Download .nc directly from Shape Generator
        const downloadPromise = page.waitForEvent('download');
        await page.click('#gen-download-nc-btn');
        const download = await downloadPromise;
        expect(download.suggestedFilename()).toBe('shape-ellipse-plc.nc');
        const ncText = readFileSync(await download.path(), 'utf-8');
        expect(ncText).toContain('(shape-ellipse)');
        expect(ncText).toContain('G03');
        expect(ncText).toContain('M02');

        // Send shape to DXF CAM Editor
        await page.click('#gen-send-dxf-cam-btn');
        await expect(page.locator('#workspace-dxf-cam')).toHaveClass(/active/);
        await expect(page.locator('#dxf-file-meta')).toContainText('shape-ellipse.dxf');
        await expect(page.locator('#dxf-file-meta')).toContainText('Segments: 4');

        // Return to Generator, toggle Pixelated Mode, and Generate & Preview .nc in 3D Visualizer
        await page.click('#workspace-tabs button[data-workspace="generator"]');
        await page.locator('label[for="gen-pixel-toggle"]').click();
        await expect(page.locator('#gen-pixel-toggle')).toBeChecked();
        await page.click('#gen-preview-nc-btn');

        await expect(page.locator('#workspace-visualizer')).toHaveClass(/active/);
        await expect(page.locator('#gcode-text')).toHaveValue(/M02/);
        const pts = Number(await page.locator('#stat-points').innerText());
        expect(pts).toBeGreaterThan(10);

        expect(errors).toEqual([]);
    });

    test('Sheet Nesting supports Footprint, Puzzle, Common-Line / Tangent Circle Wave, Axis Priority toggles, Scrap Cutoff, and 3D .nc preview', async ({ page }) => {
        const errors = [];
        page.on('pageerror', (err) => errors.push(err.message));
        page.on('console', (msg) => {
            if (msg.type() === 'error') errors.push(msg.text());
        });

        await page.goto('/');

        // 1. Generate a Triangle (3-sided polygon, sharp corners) and send to Sheet Nesting
        await page.click('#workspace-tabs button[data-workspace="generator"]');
        await page.locator('#gen-points').fill('3');
        await page.locator('#gen-points').dispatchEvent('input');
        await page.locator('#gen-corner').fill('0');
        await page.locator('#gen-corner').dispatchEvent('input');
        await page.locator('#gen-dia').fill('250');
        await page.locator('#gen-dia').dispatchEvent('input');

        await page.click('#gen-send-nesting-btn');
        await expect(page.locator('#workspace-nesting')).toHaveClass(/active/);

        // Compare Footprint vs Puzzle count on the 1220x2440 sheet
        await page.click('#nest-mode-selector button[data-nest-mode="footprint"]');
        const footprintCount = Number(await page.locator('#nest-stat-count').innerText());
        expect(footprintCount).toBeGreaterThan(10);

        await page.click('#nest-mode-selector button[data-nest-mode="puzzle"]');
        const puzzleCount = Number(await page.locator('#nest-stat-count').innerText());
        expect(puzzleCount).toBeGreaterThan(footprintCount);

        // Switch to Common-Line mode -> spacing locks to 0 and shows positive cut savings
        await page.click('#nest-mode-selector button[data-nest-mode="common-line"]');
        await expect(page.locator('#nest-spacing')).toBeDisabled();
        await expect(page.locator('#nest-stat-opt')).toHaveText('Common-Line Deduplication');

        // Enable Scrap Cutoff and limit quantity to 12 parts so remnant is large
        await page.locator('label[for="nest-fill-sheet"]').click();
        await page.fill('#nest-target-count', '12');
        await page.locator('#nest-target-count').dispatchEvent('input');
        await page.locator('label[for="nest-scrap-toggle"]').click();
        await expect(page.locator('#nest-scrap-controls')).toBeVisible();

        // Generate & Preview nested .nc in 3D Visualizer
        await page.click('#nest-preview-nc-btn');
        await expect(page.locator('#workspace-visualizer')).toHaveClass(/active/);
        await expect(page.locator('#gcode-text')).toHaveValue(/M02/);

        // 2. Now send a Perfect Circle from Generator -> Nesting -> Common-Line Tangent Wave & 6-circle Compact Flower!
        await page.click('#workspace-tabs button[data-workspace="generator"]');
        await page.click('#gen-shape-tabs button[data-gen-tab="ellipse"]');
        await page.click('.preset-card[data-preset-name="Perfect Circle"]');
        await page.click('#gen-send-nesting-btn');
        await expect(page.locator('#workspace-nesting')).toHaveClass(/active/);

        // Ensure X Axis Priority + Common-Line -> activates Tangent Wave!
        await page.click('#nest-mode-selector button[data-nest-mode="common-line"]');
        await expect(page.locator('#nest-stat-opt')).toHaveText('Tangent Wave (G1 Continuous)');

        // Download nested wave .nc
        const dlPromise = page.waitForEvent('download');
        await page.click('#nest-download-nc-btn');
        const dl = await dlPromise;
        const nc = readFileSync(await dl.path(), 'utf-8');
        expect(nc).toContain('G02');
        expect(nc).toContain('G03');
        expect(nc).toContain('M02');

        // Turn Prioritize X OFF (both X & Y OFF) -> Compact Cluster mode for 6 circles!
        await page.fill('#nest-target-count', '6');
        await page.locator('#nest-target-count').dispatchEvent('input');
        await page.locator('label[for="nest-prio-x"]').click();
        await expect(page.locator('#nest-prio-x')).not.toBeChecked();
        await expect(page.locator('#nest-prio-y')).not.toBeChecked();
        await expect(page.locator('#nest-axis-mode-label')).toContainText('Compact Cluster');
        await expect(page.locator('#nest-stat-count')).toHaveText('6');

        expect(errors).toEqual([]);
    });
});
