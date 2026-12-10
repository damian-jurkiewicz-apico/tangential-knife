import { test, expect } from '@playwright/test';
import { readFileSync, existsSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath, pathToFileURL } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const samplePath = resolve(__dirname, '../../Lesa2-BackPanel.nc');
const sampleGCode = readFileSync(samplePath, 'utf-8');
const standaloneDistPath = resolve(__dirname, '../../dist/gcode-visualiser.html');
const standaloneFileUrl = pathToFileURL(standaloneDistPath).href;

test.describe('G-Code Visualizer E2E (dev server)', () => {
    test('loads cleanly without console or page errors and renders 3D canvas', async ({ page }) => {
        const errors = [];
        page.on('pageerror', (err) => errors.push(err.message));
        page.on('console', (msg) => {
            if (msg.type() === 'error') errors.push(msg.text());
        });

        await page.goto('/');

        await expect(page).toHaveTitle(/G-Code Visualizer/);
        await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(26, 26, 26)');
        await expect(page.locator('#file-input-fallback')).toBeHidden();
        await expect(page.locator('#reload-file-btn')).toBeHidden();

        const canvas = page.locator('#canvas3d');
        await expect(canvas).toBeVisible();

        const box = await canvas.boundingBox();
        expect(box.width).toBeGreaterThan(300);
        expect(box.height).toBeGreaterThan(300);

        expect(errors).toEqual([]);
    });

    test('visualizes Lesa2-BackPanel.nc and updates stats, filters, range slider, and controls', async ({ page }) => {
        const errors = [];
        page.on('pageerror', (err) => errors.push(err.message));
        page.on('console', (msg) => {
            if (msg.type() === 'error') errors.push(msg.text());
        });

        await page.goto('/');

        // Paste Lesa2-BackPanel.nc into Quick Paste and visualize
        await page.fill('#gcode-text', sampleGCode);
        await page.click('#parse-text-btn');

        // Verify Path Statistics populated
        await expect(page.locator('#stat-rotations')).toHaveText('18');
        await expect(page.locator('#stat-x')).toHaveText('0.0 / 1036.0');
        await expect(page.locator('#stat-y')).toHaveText('0.0 / 2036.0');
        await expect(page.locator('#stat-z')).toHaveText('0.0 / 13.0');
        await expect(page.locator('#stat-f')).toHaveText('400 / 72000');

        const pointsText = await page.locator('#stat-points').innerText();
        expect(Number(pointsText)).toBeGreaterThan(50);

        // Verify Range Slider reflects total lines
        const expectedLines = String(sampleGCode.split('\n').length);
        await expect(page.locator('#slider-total-val')).toHaveText(expectedLines);
        await expect(page.locator('#slider-start-val')).toHaveText('1');
        await expect(page.locator('#slider-end-val')).toHaveText(expectedLines);

        // Verify Move Type checkboxes generated
        const checkboxes = page.locator('#feedrate-checkboxes input[type="checkbox"]');
        expect(await checkboxes.count()).toBeGreaterThanOrEqual(4);

        // Toggle first checkbox off and back on
        await checkboxes.first().uncheck();
        await expect(checkboxes.first()).not.toBeChecked();
        await checkboxes.first().check();
        await expect(checkboxes.first()).toBeChecked();

        // Lower Panel Height (Z Cutoff) below 13 to trigger AIR and Q categories
        await page.fill('#air-threshold', '10');
        await page.locator('#air-threshold').dispatchEvent('input');
        await expect(page.locator('#feedrate-checkboxes')).toContainText('Move Type - Q:');
        await expect(page.locator('#feedrate-checkboxes')).toContainText('Move Type - AIR:');

        // Test Knife Visualisation mode buttons
        await page.click('#knife-mode-selector button[data-mode="orientation"]');
        await expect(page.locator('#knife-mode-selector button[data-mode="orientation"]')).toHaveClass(/active/);
        await page.click('#knife-mode-selector button[data-mode="rotation"]');
        await expect(page.locator('#knife-mode-selector button[data-mode="rotation"]')).toHaveClass(/active/);
        await page.click('#knife-mode-selector button[data-mode="both"]');
        await expect(page.locator('#knife-mode-selector button[data-mode="both"]')).toHaveClass(/active/);

        // Test Camera Views & Rotation Pad buttons
        for (const view of ['top', 'front', 'side', 'home']) {
            await page.click(`#sidebar button[data-view="${view}"]`);
        }
        await page.click('#rotation-pad button[title="Rotate Up"]');
        await page.click('#rotation-pad button[title="Rotate Left"]');
        await page.click('#rotation-pad button[title="Reset View"]');

        // Test Advanced Sliders
        await page.locator('#feed-thickness-slider').fill('3.5');
        await page.locator('#feed-thickness-slider').dispatchEvent('input');
        await expect(page.locator('#feed-thickness-slider-val')).toHaveText('3.5 px');

        await page.locator('#vector-length-slider').fill('80');
        await page.locator('#vector-length-slider').dispatchEvent('input');
        await expect(page.locator('#vector-length-slider-val')).toHaveText('80 mm');

        await page.locator('#arc-radius-slider').fill('45');
        await page.locator('#arc-radius-slider').dispatchEvent('input');
        await expect(page.locator('#arc-radius-slider-val')).toHaveText('45 mm');

        // Test Range Slider narrowing (dual overlapping height:0 range inputs)
        await page.locator('#range-start').evaluate((el) => {
            el.value = '10';
            el.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await expect(page.locator('#slider-start-val')).toHaveText('11');

        // Verify PLC Preview miniature widget rendered 256x512 white bg / black FEED_XY contour
        await expect(page.locator('#plc-preview-panel')).toBeVisible();
        await expect(page.locator('#plc-preview-meta')).toContainText('FEED_XY:');
        await expect(page.locator('#plc-preview-meta')).toContainText('16384 B');
        const pixelStats = await page.locator('#plc-preview-canvas').evaluate((canvas) => {
            const ctx = canvas.getContext('2d');
            const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
            let black = 0;
            let white = 0;
            for (let i = 0; i < data.length; i += 4) {
                if (data[i] === 0 && data[i + 1] === 0 && data[i + 2] === 0) black++;
                else if (data[i] === 255 && data[i + 1] === 255 && data[i + 2] === 255) white++;
            }
            return { width: canvas.width, height: canvas.height, black, white };
        });
        expect(pixelStats.width).toBe(256);
        expect(pixelStats.height).toBe(512);
        expect(pixelStats.black).toBeGreaterThan(500);
        expect(pixelStats.white).toBeGreaterThan(100000);

        // Verify Export PLC miniature toggle is checked by default (ON)
        const exportToggle = page.locator('#export-plc-toggle');
        await expect(exportToggle).toBeChecked();

        // Verify Export Gcode button (toggle ON) downloads enriched .nc file with 512 HEX comment lines
        const downloadPromise = page.waitForEvent('download');
        await page.click('#export-gcode-btn');
        const download = await downloadPromise;
        expect(download.suggestedFilename()).toBe('toolpath-plc.nc');
        const downloadedPath = await download.path();
        const exportedText = readFileSync(downloadedPath, 'utf-8');
        const exportedLines = exportedText.split('\n');
        expect(exportedLines[0]).toBe('(PLC_PREVIEW_BEGIN 256x512 1BPP HEX)');
        expect(exportedLines[513]).toBe('(PLC_PREVIEW_END)');
        expect(exportedLines[1]).toMatch(/^\([0-9A-F]{64}\)$/);
        expect(exportedText).toContain('(Lesa2-BackPanel)');

        // Toggle OFF and verify Export Gcode downloads .nc without PLC miniature
        await page.locator('label[for="export-plc-toggle"]').click();
        await expect(exportToggle).not.toBeChecked();

        const downloadNoPlcPromise = page.waitForEvent('download');
        await page.click('#export-gcode-btn');
        const downloadNoPlc = await downloadNoPlcPromise;
        expect(downloadNoPlc.suggestedFilename()).toBe('toolpath.nc');
        const downloadedNoPlcPath = await downloadNoPlc.path();
        const exportedNoPlcText = readFileSync(downloadedNoPlcPath, 'utf-8');
        expect(exportedNoPlcText).not.toContain('PLC_PREVIEW_BEGIN');
        expect(exportedNoPlcText).not.toContain('PLC_PREVIEW_END');
        expect(exportedNoPlcText).toContain('(Lesa2-BackPanel)');
        expect(exportedNoPlcText).toContain('M02');

        expect(errors).toEqual([]);
    });
});

test.describe('G-Code Visualizer E2E (dist/gcode-visualiser.html over file://)', () => {
    test('works directly over file:// with dark styles, 3D canvas, and Load/Reload .nc button', async ({ page }) => {
        test.skip(!existsSync(standaloneDistPath), 'Run "npm run build" to generate dist/gcode-visualiser.html');
        const errors = [];
        page.on('pageerror', (err) => errors.push(err.message));
        page.on('console', (msg) => {
            if (msg.type() === 'error') errors.push(msg.text());
        });

        // Mock File System Access API to simulate selecting Lesa2-BackPanel.nc
        await page.addInitScript((gcodeContent) => {
            window.showOpenFilePicker = async () => [
                {
                    getFile: async () => ({
                        text: async () => gcodeContent,
                    }),
                },
            ];
        }, sampleGCode);

        await page.goto(standaloneFileUrl);

        // Verify styles loaded properly (dark theme, not unstyled white page)
        await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(26, 26, 26)');
        await expect(page.locator('#sidebar')).toHaveCSS('background-color', 'rgb(37, 37, 38)');
        await expect(page.locator('#file-input-fallback')).toBeHidden();
        await expect(page.locator('#reload-file-btn')).toBeHidden();

        // Click Load .nc / .gcode file button
        await page.click('#load-file-btn');

        // Verify Reload button becomes visible and G-code is parsed & rendered
        await expect(page.locator('#reload-file-btn')).toBeVisible();
        await expect(page.locator('#stat-rotations')).toHaveText('18');
        await expect(page.locator('#stat-x')).toHaveText('0.0 / 1036.0');
        await expect(page.locator('#stat-y')).toHaveText('0.0 / 2036.0');

        // Verify Reload button re-reads file cleanly
        await page.click('#reload-file-btn');
        await expect(page.locator('#stat-rotations')).toHaveText('18');

        // Verify WebGL canvas has real dimensions
        const box = await page.locator('#canvas3d').boundingBox();
        expect(box.width).toBeGreaterThan(300);
        expect(box.height).toBeGreaterThan(300);

        expect(errors).toEqual([]);
    });
});
