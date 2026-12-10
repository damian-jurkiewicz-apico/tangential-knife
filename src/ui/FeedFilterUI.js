import { getCategoryCssColor, getCategoryLabel } from '../gcode/classifier.js';

/**
 * Renders and manages the dynamic Move Type / Feed|Z filter checkboxes.
 */
export class FeedFilterUI {
    constructor(containerEl, { onToggleGroup }) {
        this.container = containerEl;
        this.onToggleGroup = onToggleGroup;
    }

    render(feedGroups) {
        this.container.innerHTML = '';

        for (const { category, items } of feedGroups) {
            if (!items.length) continue;

            const catLabel = document.createElement('div');
            catLabel.className = 'feed-category-label';
            catLabel.innerText = getCategoryLabel(category);
            this.container.appendChild(catLabel);

            const hexColor = getCategoryCssColor(category);

            for (const item of items) {
                const lbl = document.createElement('label');
                lbl.className = 'checkbox-container';
                lbl.innerHTML =
                    `<input type="checkbox" checked data-group="${item.groupKey}"> ` +
                    `<span class="feed-color-badge" style="background:${hexColor}"></span> ` +
                    `${item.label}`;

                const checkbox = lbl.querySelector('input');
                checkbox.addEventListener('change', (e) => {
                    this.onToggleGroup(item.groupKey, e.target.checked);
                });

                this.container.appendChild(lbl);
            }
        }
    }
}
