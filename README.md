# Awesome File Uploader

Extensão (Chrome/Chromium e Firefox, Manifest V3) que intercepta o seletor de arquivos dos sites e abre uma caixinha onde você **cola (Ctrl+V)** a imagem, arrasta um arquivo ou cai pro seletor normal.

## Instalar

**Chrome / Chromium / Edge / Brave**
1. Abra `chrome://extensions`
2. Ative o **Modo do desenvolvedor**
3. **Carregar sem compactação** → selecione esta pasta

**Firefox (128+)**
- Temporário (some ao fechar): `about:debugging#/runtime/this-firefox` → **Carregar extensão temporária** → `manifest.json`
- Permanente: use o Firefox Developer Edition/Nightly com `xpinstall.signatures.required = false` em `about:config`, gere o zip (`cd` nesta pasta e `zip -r ../afu.xpi .`) e instale em `about:addons`. Ou assine pelo AMO como "unlisted".
- Se não funcionar num site, confira em `about:addons` → extensão → **Permissões** se "Acessar seus dados em todos os sites" está ligado.

## Uso

- Clique no botão de upload de qualquer site → abre a caixinha.
- `Ctrl+V` cola a imagem; `Enter` envia; `Esc` cancela.
- **Do computador…** abre o seletor normal. **Shift+clique** no botão do site também pula a caixinha.
- Se o site só aceita um formato (ex.: `.jpg`) e você cola PNG, converte automaticamente.
- Imagens coladas ganham nome `colado-AAAAMMDD-HHMMSS.png` em vez de `image.png`.
- Só intercepta inputs que aceitam imagem (ou qualquer arquivo). Upload de `.pdf`, pastas etc. segue normal.

## Como funciona

`src/inject.js` roda no contexto da página (`"world": "MAIN"`) desde o `document_start` e:

- captura cliques em `<input type="file">` (diretos, via `<label>`, via teclado) e cancela o default;
- substitui `HTMLInputElement.prototype.click` e `.showPicker` (pega inputs criados via JS que nunca entram no DOM);
- substitui `window.showOpenFilePicker` (Chromium), devolvendo handles só-leitura.

Ao confirmar, monta um `DataTransfer`, atribui a `input.files` e dispara `input` + `change`, igual ao seletor nativo. Cancelar dispara `cancel`.

## Limitações

- Sites que só aceitam upload por **drag & drop** (sem input) não passam pelo seletor, então não são interceptados — mas esses geralmente já aceitam colar.
- Dentro de iframes a caixinha aparece no tamanho do iframe.
- O botão **Colar** usa `navigator.clipboard.read()`, que alguns sites bloqueiam; `Ctrl+V` funciona sempre.

## Testar

Abra `test/index.html` no navegador (ele carrega o script direto, sem instalar a extensão).
