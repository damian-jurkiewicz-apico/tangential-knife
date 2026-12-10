/**
 * Handles loading G-code files via File System Access API (with Reload support),
 * fallback <input type="file">, and Quick Paste textarea.
 */
export class FileLoader {
    constructor({ loadBtn, reloadBtn, fileInput, textarea, parseTextBtn, onLoadGCode, onToast }) {
        this.loadBtn = loadBtn;
        this.reloadBtn = reloadBtn;
        this.fileInput = fileInput;
        this.textarea = textarea;
        this.parseTextBtn = parseTextBtn;
        this.onLoadGCode = onLoadGCode;
        this.onToast = onToast;

        this.fileHandle = null;
        this._bindEvents();
    }

    async _readFromHandle(handle) {
        try {
            const file = await handle.getFile();
            const text = await file.text();
            this.textarea.value = text;
            this.onLoadGCode(text, file.name);
            return true;
        } catch (error) {
            console.error('Błąd odczytu pliku:', error);
            return false;
        }
    }

    _bindEvents() {
        this.loadBtn.addEventListener('click', async () => {
            try {
                if ('showOpenFilePicker' in window) {
                    [this.fileHandle] = await window.showOpenFilePicker({
                        types: [
                            {
                                description: 'G-Code Files',
                                accept: {
                                    'text/plain': ['.nc', '.gcode', '.tap', '.txt'],
                                },
                            },
                        ],
                        multiple: false,
                    });

                    if (this.fileHandle) {
                        const success = await this._readFromHandle(this.fileHandle);
                        if (success) {
                            this.reloadBtn.style.display = 'block';
                            this.onToast('Plik załadowany pomyślnie!');
                        }
                    }
                } else if (this.fileInput) {
                    this.fileInput.click();
                } else {
                    this.onToast('Twoja przeglądarka nie obsługuje odczytu plików. Użyj Chrome lub Edge.');
                }
            } catch (err) {
                if (err.name === 'AbortError') return;
                if (err.name === 'SecurityError' && this.fileInput) {
                    this.fileInput.click();
                    return;
                }
                this.onToast('Błąd podczas otwierania pliku.');
                console.error(err);
            }
        });

        if (this.fileInput) {
            this.fileInput.addEventListener('change', async (e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                const text = await file.text();
                this.textarea.value = text;
                this.onLoadGCode(text, file.name);
                this.onToast('Plik załadowany pomyślnie!');
                this.fileInput.value = '';
            });
        }

        this.reloadBtn.addEventListener('click', async () => {
            if (!this.fileHandle) return;
            const success = await this._readFromHandle(this.fileHandle);
            if (success) {
                this.onToast('Plik przeładowany pomyślnie!');
            } else {
                this.onToast('Błąd: Nie można odczytać pliku. Sprawdź, czy nie został usunięty.');
            }
        });

        this.parseTextBtn.addEventListener('click', () => {
            this.onLoadGCode(this.textarea.value);
        });

        // Prevent middle-click auto-scroll/paste in textarea
        this.textarea.addEventListener('auxclick', (e) => {
            if (e.button === 1) e.preventDefault();
        });
        this.textarea.addEventListener('mousedown', (e) => {
            if (e.button === 1) e.preventDefault();
        });
    }
}
