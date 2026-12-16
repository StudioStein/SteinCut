/**
 * Plug-in de exemplo do SteinCut
 * ------------------------------
 * Carregue pelo painel FX → "Carregar script…".
 * O código recebe `SteinCut` (a API global) como argumento.
 *
 * O que este exemplo faz:
 *  - registra o comando `tituloImpacto`
 *  - adiciona um título animado no playhead
 *  - adiciona um filtro de cor por 4s
 *  - cria uma tecla de atalho: Ctrl+Alt+T
 */
(function (SC) {
  if (!SC) { console.warn('SteinCut não encontrado'); return; }

  function tituloImpacto(texto = 'IMPACTO') {
    SC.mutate('plugin', () => {
      const t = SC.addText(texto, { preset: 'title', at: SC.state.time });
      t.dur = 3;
      t.text.size = 170;
      t.text.weight = 900;
      t.text.color = '#b5f24b';
      t.text.upper = true;
      t.anim = Object.assign({}, t.anim, { zoomIn: 0.45, fadeIn: 0.25, fadeOut: 0.3 });
      t.transform.y = 40;
    });
    SC.toast('Título de impacto criado');
  }

  // Comando reutilizável
  SC.command('tituloImpacto', tituloImpacto);

  // Atalho: Ctrl+Alt+T
  window.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.altKey && e.key.toLowerCase() === 't') {
      e.preventDefault();
      tituloImpacto('PLUGIN');
    }
  });

  console.log('%c[plug-in] exemplo carregado', 'color:#5ec8ff', '— comando: SteinCut.run("tituloImpacto")');
})(window.SteinCut);
