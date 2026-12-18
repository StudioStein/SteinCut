# SteinCut

Editor de vídeo **local-first** que roda 100% no navegador. Sem backend, sem upload, sem instalação.
Mídia fica no seu computador (IndexedDB), o projeto é salvo automaticamente no navegador (localStorage).

🔗 **App online**: <https://steincut.netlify.app/>

[![Licença: MIT](https://img.shields.io/badge/licen%C3%A7a-MIT-b5f24b)](./LICENSE)
[![Sem backend](https://img.shields.io/badge/backend-nenhum-b5f24b)]()
[![Chrome/Edge](https://img.shields.io/badge/navegador-Chrome%20%7C%20Edge-b5f24b)]()

> Feito para máquinas modestas: canvas 2D + WebAudio em vez de WebGL pesado, preview em resolução reduzida e UI enxuta.

---

## Rodando

Requisitos: **Node 18+** e Chrome/Edge atuais.

```bash
npm run dev     # gera js/config.js e sobe em http://localhost:5173
```

O app usa ES Modules, então precisa rodar por HTTP — o `npm run dev` já sobe um servidor estático sem nenhuma dependência. (Também funciona em qualquer servidor estático: `python -m http.server`, etc.)

### Chaves de API (para desenvolver)

As chaves **não ficam no repositório**. Crie um `.env` na raiz com:

```bash
PEXELS_KEY=...
FREESOUND_KEY=...
```

e rode `npm run config` (o `npm run dev` já faz isso). Sem chave o app funciona normalmente — só os bancos de imagens/vídeos e de sons ficam indisponíveis.

### Deploy no Netlify

- **Build command**: `npm run build`
- **Publish directory**: `.`
- **Environment variables**: `PEXELS_KEY` e `FREESOUND_KEY` (Site settings → Environment variables)

O `netlify.toml` já deixa isso configurado.

Requisitos de navegador: Chrome/Edge atuais (Canvas 2D, WebAudio, MediaRecorder, IndexedDB). Para a exportação rápida, WebCodecs (H.264/AAC ou VP9/Opus); sem ele o app usa o modo tempo real.

---

## O que já funciona

**Mídia**
- Importar vídeo, áudio e imagem por botão, arrastar-e-soltar ou URL
- **Biblioteca exclusiva por projeto**: cada projeto tem suas próprias mídias (com migração sem perda das antigas)
- **Pasta local vinculada** (File System Access, Chrome/Edge): árvore da pasta do computador, clique para importar um arquivo ou "Importar todos"
- Biblioteca com miniaturas, waveform e remoção
- Waveform **progressiva** baseada no áudio real: começa com uma visão genérica e vai refinando em lotes até **1 ponto por frame** (60 pontos por segundo), guardada como **números** no navegador. A miniatura da biblioteca é uma imagem de 256 px; a timeline desenha as barras em tempo real
- Arquivos permanecem locais (IndexedDB), nada é enviado para servidor

**Timeline**
- Camadas livres (sem camada principal obrigatória), incluindo camadas de filtro
- Mover clipes entre camadas, snap magnético, zoom e ajuste automático
- **Snap entre clipes** com guia visual na timeline (borda/centro de outros clipes, playhead e início)
- **Crossfade automático no overlap** (estilo Sony Vegas): ao sobrepor dois clipes na mesma camada, a opacidade (e o volume, em vídeo/áudio) faz o fade de um para o outro, com um gráfico das duas curvas na área de overlap. Botão direito escolhe a curva: Suave (in+out), Easy Out, Easy In ou Linear
- **Waveform na timeline em tempo real**: barras verticais de 1 px espaçadas de 1 px, apoiadas no fundo do clipe, amostrando os picos numéricos conforme o zoom. Volume, fade in/out e mute alteram o desenho; perto do pico a ponta fica vermelha e, passando dele, bordô
- Cortar no playhead (`B`), aparar início/fim (`Q` / `W`)
- Arrastar bordas para aparar, com limite de mídia real
- Desfazer/refazer (Ctrl+Z / Ctrl+Y), duplicar (Ctrl+D), excluir (Del)
- Régua com timecode, playhead clicável, waveform nos clipes de áudio e linha de onda em vídeos com áudio
- **Filmstrip**: frames reais do vídeo nos clipes, como CapCut/Premiere. A quantidade de frames acompanha o zoom (um frame a cada 72 px) e só o trecho visível é extraído, com cache em memória e no máximo 2 buscas simultâneas
- Em clipes com reverse, o filmstrip e a waveform são espelhados junto com o áudio
- Botões de visibilidade, mudo, bloqueio e excluir em cada camada
- **Seleção explícita de camadas**: clique no nome seleciona, Ctrl/Shift+clique seleciona várias; o lixeira da barra, o `X` da camada, o botão direito e o inspetor excluem a camada (grupos levam o conteúdo junto)
- **Reordenar camadas**: arraste o cabeçalho da camada (o grupo move com as filhas), use o botão direito ou as setas no inspetor, ou `Alt+↑` / `Alt+↓`; soltar sobre um grupo coloca a camada dentro dele
- **Menu de contexto** (botão direito) em clipes, camadas, keyframes e área vazia da timeline
- **Copiar / recortar / colar** clipes (Ctrl+C / Ctrl+X / Ctrl+V), duplicar (Ctrl+D), selecionar tudo (Ctrl+A)
- **Grupos de camadas** (estilo pasta): agrupar/desagrupar (Ctrl+G / Ctrl+Shift+G), recolher/expandir, e ocultar, silenciar, travar ou baixar a opacidade do grupo vale para todas as camadas dentro dele
- **Keyframes** por clipe com curvas de suavização (linear, ease in/out, smooth, hold ou bezier personalizada) para posição X/Y, escala, rotação, opacidade e volume: um diamante ao lado de cada atributo no inspetor liga a animação e a linha do atributo aparece na timeline, com diamantes arrastáveis e menu de suavização
- **Compound clips**: selecione 2+ clipes (vídeo, texto, áudio e filtros) e crie um clipe composto pelo menu de contexto; ele se move, corta e exporta como uma unidade, o duplo clique abre só o conteúdo dele na timeline, e "Desfazer composto" devolve os clipes às camadas

**Camadas e grupos**
- Grupo funciona como pasta: as camadas filhas ficam indentadas e recolhem junto
- A camada do grupo mostra a extensão do conteúdo das filhas: barra verde = vídeo, barra azul = áudio (só leitura, ajuda a posicionar filtros)
- Excluir o grupo exclui as camadas e clipes dentro dele; desagrupar mantém tudo
- Duplicar camada copia a camada e todos os seus clipes (com keyframes)

**Interface**
- Abas com ícones na biblioteca (Mídia, Texto, FX, Modelos, Áudio, Stock, Legendas) e no inspetor (Transformar, Composto, Cor, Animação, Transição, Áudio, Velocidade)
- Divisórias arrastáveis entre biblioteca, palco, inspetor e timeline (os tamanhos ficam salvos no navegador)
- Seleção por retângulo na timeline: arraste na área vazia para selecionar vários clipes de uma vez; clique simples continua movendo o playhead
- Destaque forte nos clipes selecionados (contorno, brilho e sobreposição) para não restar dúvida do que está selecionado
- Edição em frames: com zoom alto o playhead fecha no frame e a régua mostra a grade de frames; clipes de vídeo e imagem sempre movem/apararam em frames inteiros (áudio continua livre, alinhado à waveform)
- Todo slider tem campo numérico ao lado para digitar o valor exato
- Layout adaptativo: Play, transporte e botão de importar continuam visíveis em janelas baixas

**Transformação**
- Posição, escala, rotação, opacidade, blend modes, alinhamento (reset, espelhar H/V)
- **Largura e altura** em px do projeto, com cadeado de proporção (ou estique livre eixo a eixo)
- **Alinhamento 3×3** do elemento dentro do frame (esquerda/centro/direita × topo/meio/base)
- **Controles no preview**: com um clipe selecionado, alças de redimensionamento nas bordas/cantos e alça de rotação; snaps ao centro/bordas do frame e às bordas/centros dos outros elementos, com guias visíveis
- **Abas de máscara no preview** (quando a máscara está ligada): Elemento, Máscara (caixa ajustável com snaps) ou Mascarado
- Máscara retangular/elipse, com inversão, feather (suavidade) e cantos arredondados no retângulo
- Ajustes de cor em três grupos: **Luz** (exposição, contraste, highlights, shadows, whites, blacks), **Cor** (temperatura, tint, vibração, saturação) e **Detalhe e efeito** (sharpen, clarity, noise, fade, vignette) - processados por pixel (contraste na luminância, sem achatar a cor)
- Velocidade (0.1x–8x) e reverse (prévia; reverse longo é custoso)

**Animação e transições**
- Presets de animação: fade in/out, zoom in/out, zoom full
- **Shake** para vídeo e imagem: distância X/Y, velocidade e motion blur
- Transições de entrada/saída: fade, fade to white, fade to black, blur fade

**Áudio**
- Fade in/out por clipe, volume por clipe e por camada **em decibéis** (−60 a +6 dB), mute por camada
- Mixagem via WebAudio (ganho por clipe + master)
- Separar áudio do vídeo (detach)
- **Banco de sons** via Freesound (chave padrão embutida): busque efeitos sonoros, ordene (relevância, mais baixados, duração…), toque o preview e importe o arquivo para a timeline

**Modelos**
- Modelos prontos (Abertura com fade, Lower third, Contagem 3·2·1, Legenda social) aplicados no playhead
- Salve a seleção como modelo e reutilize textos, estilos, efeitos e compostos em qualquer projeto
- Modelos ficam no navegador (localStorage), sem upload

**Texto**
- Camadas de texto com Google Fonts, tamanho, peso, cor, alinhamento, espaçamento
- Caixa de texto, fundo, opacidade do fundo, borda, sombra, presets
- Animação por preset + transições

**Compound clips**
- Selecione 2 ou mais clipes (vídeo, texto, áudio, filtros) e use "Criar clipe composto" no botão direito
- O composto vira um clipe único: mover, aparar, cortar, duplicar, copiar e exportar valem para o conjunto
- Áudio e filtros entram junto e continuam valendo na prévia e na exportação
- **Duplo clique abre o composto**: a timeline mostra só o conteúdo dele, com barra de navegação (Projeto › Composto › …) e Esc para voltar
- Dentro do composto você edita camadas, clipes, grupos e até cria compostos aninhados
- "Desfazer composto" restaura os clipes nas camadas, recortados pela janela atual do composto

**Camadas de filtro**
- Efeito aplicado a todas as camadas abaixo (`below`)
- Ou apenas à camada imediatamente abaixo (`mask`)
- Presets prontos no painel FX

**Keyframes**
- Propriedades animáveis: posição X/Y, escala, rotação, opacidade, volume e máscara (X, Y, largura, altura, cantos, suavidade)
- Diamante ao lado do atributo no inspetor: liga/desliga o keyframe no playhead (estilo After Effects)
- Linha por atributo na timeline, logo abaixo da camada do clipe selecionado, com diamantes arrastáveis e linha do tempo do clipe
- Duplo clique numa linha adiciona keyframe naquele ponto; botão direito na linha ou no diamante abre suavização e remoção
- Suavização por trecho (do keyframe até o próximo): linear, ease in, ease out, smooth, hold ou curva bezier personalizada (editor com handles arrastáveis, presets e prévia)
- Máscara com feather (suavidade) para bordas suaves em retângulo, elipse e invertida
- Auto-keyframe ao editar uma propriedade que já está animada
- Keyframes acompanham trim, velocidade e split do clipe
- Volume animado vale na prévia e na exportação

**Projeto**
- Resolução e fps configuráveis (480p a 4K)
- Troca de resolução com opções: esticar, escalar, âncora (centro/topo/base/esquerda/direita)
- Fundo do projeto, grade e cor de fundo
- Autosave, lista de projetos, renomear, duplicar, excluir
- Importar/exportar projeto em JSON

**Exportação**
- **Rápida (padrão)** — WebCodecs: codifica quadro a quadro e mixa o áudio offline. **MP4 (H.264 + AAC)** sai pronto para Instagram/WhatsApp; **WebM (VP9/VP8 + Opus)** como alternativa. Muxers próprios, sem dependências. Não espera o tempo real: um projeto de 5s com imagem + texto + áudio exporta em cerca de 1s em máquina modesta.
- **Tempo real** — MediaRecorder (WebM), para navegadores sem WebCodecs ou como plano B.
- Progresso, cancelamento e mensagem de erro amigável
- Exportar frame atual em PNG

**Legendas**
- Ditado ao vivo com Web Speech API (pt-BR), criando clipes de texto no playhead
- **Transcrição automática com Whisper** via [browser-whisper](https://github.com/tanpreetjolly/browser-whisper): o áudio da timeline inteira (inclusive dentro de compostos) é pré-renderizado, reduzido a 16 kHz e transcrito localmente. Escolha o modelo (tiny/base/small) e o idioma. Roda 100% no navegador (WebGPU com fallback WASM)
- **Camada Transcrição**: os blocos viram uma camada especial chamada "Transcrição" com clipes de texto ligados aos tempos do áudio
- **Painel de transcrição editável**: edite o texto de cada bloco, divida blocos, adicione no playhead ou exclua. Mover, aparar ou dividir na timeline reflete no painel (e vice-versa)
- **Exportar SRT** da transcrição a qualquer momento
- Importação de SRT/VTT

---

## Atalhos

| Tecla | Ação |
|---|---|
| `Espaço` | Play / pause |
| `B` | Cortar no playhead |
| `Q` / `W` | Aparar início / fim até o playhead |
| `S` | Liga/desliga snap |
| `T` | Novo texto |
| `Del` | Excluir clipes ou camadas selecionadas |
| `Ctrl+Z` / `Ctrl+Y` | Desfazer / refazer |
| `Ctrl+D` | Duplicar clipes |
| `Ctrl+C` / `Ctrl+X` / `Ctrl+V` | Copiar / recortar / colar |
| `Ctrl+A` | Selecionar todos os clipes |
| `Ctrl+G` / `Ctrl+Shift+G` | Agrupar / desagrupar camadas |
| `Alt+↑` / `Alt+↓` | Mover camada para cima / baixo |
| Arrastar camada | Reordenar camadas e grupos |
| `Ctrl+S` | Salvar agora |
| `←` / `→` | 1 frame (Shift = 1s) |
| `+` / `-` | Zoom da timeline |
| `Home` / `End` | Início / fim |
| `Esc` | Fechar modal / limpar seleção |

---

## Onde ficam os dados

| Dado | Onde |
|---|---|
| Projeto (JSON) | `localStorage` — chaves `sc.index`, `sc.p.<id>`, `sc.active`, `sc.settings` |
| Mídia (blobs) | IndexedDB `steincut`, store `media` |
| Configurações | `localStorage` — `sc.settings` (inclui chave da API Pexels e resolução de preview) |

Limpar dados do site apaga projetos e mídia. Use **Exportar projeto** para backup — o JSON guarda a timeline, mas **não** os arquivos de mídia (que continuam no IndexedDB deste navegador).

---

## Plugins

Qualquer script pode controlar o editor pela API `window.SteinCut`:

```js
SteinCut.mutate('meu-plugin', () => {
  const c = SteinCut.addText('Olá', { at: 0 });
  c.text.color = '#b5f24b';
});

SteinCut.command('meuComando', () => SteinCut.toast('rodou'));
SteinCut.run('meuComando');
```

Carregue em **FX → Scripts & plugins → Carregar script…**. Exemplo completo em [`plugins/exemplo.js`](plugins/exemplo.js).

Principais membros: `project`, `state`, `assets`, `addText`, `addAsset`, `addClip`, `addFilter`, `exportFast`, `exportVideo`, `exportFrame`, `fastExportSupported`, `exportFormatsSupport`, `newClip`, `newTrack`, `mutate`, `split`, `seek`, `play`, `pause`, `toggle`, `render`, `toast`, `on`, `emit`, `openModal`, `command`, `run`.

`exportFast(opts)` aceita `format: 'mp4' | 'webm'` (padrão `mp4`), `width`, `height`, `fps`, `bitrate` e `audio`.

---

## Limitações conhecidas (v0.10)

- A exportação rápida gera **MP4 (H.264 + AAC)** quando o navegador oferece esses codificadores (Chrome/Edge atuais). Caso contrário, use **WebM** (VP9/VP8 + Opus).
- WebCodecs está disponível no Chrome/Edge atuais. Em navegadores sem suporte o modal cai automaticamente no modo tempo real.
- No modo tempo real o WebM do MediaRecorder pode abrir sem duração até ser remuxado; os modos rápidos gravam a duração correta.
- Reverse de vídeos longos é feito em tempo real e pode ficar pesado.
- Grupos não podem ser aninhados (um grupo dentro de outro); agrupar uma camada já agrupada a move para o novo grupo.
- Transcrição com Whisper baixa o runtime e o modelo (~120 MB no tiny) na primeira vez; depois fica em cache (OPFS) e roda offline. Para WASM com threads, sirva a página com COOP/COEP (`same-origin` / `require-corp`) — sem isso o navegador cai no modo single-thread, mais lento.
- Pexels e Freesound usam chaves injetadas no build (ENV); sem elas os bancos ficam indisponíveis. Quem usa a mesma chave divide a cota
- Alguns formatos de vídeo (ex.: HEVC em MP4) podem não abrir no Chrome.
- A waveform progressiva usa **1 ponto por frame a 60 fps** e desenha a imagem em resolução nativa (até 65.000 px, o limite do canvas no Chrome). Mídias acima de ~18 minutos são reamostradas nesse teto.
- Os frames do filmstrip são extraídos na hora e ficam num cache em memória (240 por mídia, em passos de 50 ms). Eles não são salvos no projeto: ao reabrir a página, só o trecho visível é extraído de novo.

---

## Roadmap curto

1. **v0.10 (atual)** - modelos de projeto, banco de sons (Freesound), transcrição automática com Whisper no navegador, controles no preview e crossfade automático
2. **Próximo** - biblioteca de músicas ampliada, templates da comunidade e melhorias na transcrição (pontuação/idiomas)

---

## Licença

[MIT](./LICENSE) © SteinCut.

Feito para ser leve. Sem updater, sem telemetria, sem conta.
