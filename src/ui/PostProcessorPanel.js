/**
 * Declarative UI controller for all `tangential-blade-vergano.cps` postprocessor parameters.
 * Driven directly by `POST_PROCESSOR_GROUPS` from `src/gcode/postProcessor.js`.
 */
import {
    POST_PROCESSOR_GROUPS,
    createDefaultPostProcessorParams,
} from '../gcode/postProcessor.js';

export class PostProcessorPanel {
    constructor({ container, resetBtn, state, onKnifeDimensionsChange, onParamsChange }) {
        this.container = container;
        this.resetBtn = resetBtn;
        this.state = state;
        this.onKnifeDimensionsChange = onKnifeDimensionsChange;
        this.onParamsChange = onParamsChange;
        this.inputMap = new Map();

        this._render();
        this._bindReset();
    }

    _render() {
        this.container.innerHTML = '';
        this.inputMap.clear();

        POST_PROCESSOR_GROUPS.forEach((group, idx) => {
            const details = document.createElement('details');
            details.className = 'pp-group';
            details.dataset.ppGroup = group.id;
            if (idx === 0) details.open = true;

            const summary = document.createElement('summary');
            summary.textContent = group.title;
            details.appendChild(summary);

            const body = document.createElement('div');
            body.className = 'pp-group-body';

            for (const param of group.params) {
                if (param.type === 'boolean') {
                    const label = document.createElement('label');
                    label.className = 'toggle-row';
                    label.style.marginTop = '0';
                    label.title = param.description;

                    const textSpan = document.createElement('span');
                    textSpan.className = 'toggle-label';
                    textSpan.textContent = param.title;

                    const switchSpan = document.createElement('span');
                    switchSpan.className = 'toggle-switch';

                    const input = document.createElement('input');
                    input.type = 'checkbox';
                    input.id = `pp-${param.key}`;
                    input.dataset.ppKey = param.key;
                    input.checked = Boolean(this.state.postProcessor[param.key]);

                    const slider = document.createElement('span');
                    slider.className = 'toggle-slider';

                    switchSpan.appendChild(input);
                    switchSpan.appendChild(slider);
                    label.appendChild(textSpan);
                    label.appendChild(switchSpan);
                    body.appendChild(label);

                    input.addEventListener('change', () => {
                        this.state.postProcessor[param.key] = input.checked;
                        this.onParamsChange?.(param.key, input.checked);
                    });

                    this.inputMap.set(param.key, input);
                } else {
                    const row = document.createElement('div');
                    row.className = 'cfg-row';
                    row.title = param.description;

                    const label = document.createElement('label');
                    label.className = 'pp-param-label';
                    label.htmlFor = `pp-${param.key}`;
                    label.innerHTML = param.unit
                        ? `${param.title} <span class="pp-param-unit">(${param.unit})</span>`
                        : param.title;

                    const input = document.createElement('input');
                    input.type = 'number';
                    input.id = `pp-${param.key}`;
                    input.dataset.ppKey = param.key;
                    input.className = 'cfg-input';
                    if (param.min !== undefined) input.min = String(param.min);
                    if (param.max !== undefined) input.max = String(param.max);
                    if (param.step !== undefined) input.step = String(param.step);
                    input.value = String(this.state.postProcessor[param.key]);

                    input.addEventListener('input', () => {
                        const val = parseFloat(input.value);
                        if (Number.isNaN(val)) return;
                        this.state.postProcessor[param.key] = val;

                        if (
                            param.key === 'knifeHeight' ||
                            param.key === 'knifeWidthTop' ||
                            param.key === 'knifeWidthBottom'
                        ) {
                            this.state.knife.height = this.state.postProcessor.knifeHeight;
                            this.state.knife.maxWidth = this.state.postProcessor.knifeWidthTop;
                            this.state.knife.tipWidth = this.state.postProcessor.knifeWidthBottom;
                            this.onKnifeDimensionsChange?.();
                        }

                        this.onParamsChange?.(param.key, val);
                    });

                    row.appendChild(label);
                    row.appendChild(input);
                    body.appendChild(row);

                    this.inputMap.set(param.key, input);
                }
            }

            details.appendChild(body);
            this.container.appendChild(details);
        });
    }

    _bindReset() {
        if (!this.resetBtn) return;
        this.resetBtn.addEventListener('click', () => {
            const defaults = createDefaultPostProcessorParams();
            Object.assign(this.state.postProcessor, defaults);
            this.state.knife.height = defaults.knifeHeight;
            this.state.knife.maxWidth = defaults.knifeWidthTop;
            this.state.knife.tipWidth = defaults.knifeWidthBottom;
            this.syncFromState();
            this.onKnifeDimensionsChange?.();
            this.onParamsChange?.('reset', defaults);
        });
    }

    syncFromState() {
        // Keep postProcessor knife fields synced with shared state.knife
        this.state.postProcessor.knifeHeight = this.state.knife.height;
        this.state.postProcessor.knifeWidthTop = this.state.knife.maxWidth;
        this.state.postProcessor.knifeWidthBottom = this.state.knife.tipWidth;

        for (const [key, input] of this.inputMap.entries()) {
            const val = this.state.postProcessor[key];
            if (input.type === 'checkbox') {
                input.checked = Boolean(val);
            } else if (val !== undefined) {
                input.value = String(val);
            }
        }
    }
}
