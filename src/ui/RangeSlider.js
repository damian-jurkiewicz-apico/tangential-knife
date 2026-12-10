/**
 * Manages the dual-handle G-code line range slider and highlight bar.
 */
export class RangeSlider {
    constructor({ startInput, endInput, highlightEl, startValEl, endValEl, totalValEl, onRangeChange }) {
        this.startInput = startInput;
        this.endInput = endInput;
        this.highlightEl = highlightEl;
        this.startValEl = startValEl;
        this.endValEl = endValEl;
        this.totalValEl = totalValEl;
        this.onRangeChange = onRangeChange;
        this.totalLines = 0;

        this.startInput.addEventListener('input', () => {
            if (parseInt(this.startInput.value, 10) > parseInt(this.endInput.value, 10)) {
                this.startInput.value = this.endInput.value;
            }
            this.update();
        });

        this.endInput.addEventListener('input', () => {
            if (parseInt(this.endInput.value, 10) < parseInt(this.startInput.value, 10)) {
                this.endInput.value = this.startInput.value;
            }
            this.update();
        });
    }

    setTotalLines(totalLines) {
        this.totalLines = totalLines;
        const maxIdx = Math.max(0, totalLines - 1);
        this.startInput.min = 0;
        this.startInput.max = maxIdx;
        this.startInput.value = 0;

        this.endInput.min = 0;
        this.endInput.max = maxIdx;
        this.endInput.value = maxIdx;

        this.totalValEl.innerText = totalLines;
        this.update();
    }

    update() {
        let minVal = parseInt(this.startInput.value, 10) || 0;
        let maxVal = parseInt(this.endInput.value, 10) || 0;
        if (minVal > maxVal) {
            [minVal, maxVal] = [maxVal, minVal];
        }

        const total = this.totalLines > 0 ? this.totalLines : 1;
        const leftPercent = (minVal / total) * 100;
        const rightPercent = (maxVal / total) * 100;

        this.highlightEl.style.left = `${leftPercent}%`;
        this.highlightEl.style.width = `${rightPercent - leftPercent}%`;

        this.startValEl.innerText = this.totalLines > 0 ? minVal + 1 : 0;
        this.endValEl.innerText = this.totalLines > 0 ? maxVal + 1 : 0;

        this.onRangeChange(minVal, maxVal);
    }
}
