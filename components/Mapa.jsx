'use client';
// Mapa — MapLibre GL (API do Mapbox GL) + Deck.gl.
// • Polígonos (UFs, municípios, biomas) como camadas nativas, coloridas com expressões
//   (data-driven styling) que leem o valor do feature-state → trocar indicador não
//   reprocessa geometria. GeoJSON é fatiado em vector tiles no cliente (geojson-vt).
// • Deck.gl (MapboxOverlay) para pontos do Sebrae, siglas das UFs e a prancha (Destaques).
// Para usar Mapbox GL: troque o import por `mapbox-gl`, defina mapboxgl.accessToken e
// (opcional) um style de mapa base em NEXT_PUBLIC_MAP_STYLE.
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { KitSvg } from './Icon';
import { fotoIG } from '@/lib/dados/igFotos';
import { asset } from '@/lib/asset';
import Icon from './Icon';
import maplibregl from 'maplibre-gl';
import { MapboxOverlay } from '@deck.gl/mapbox';
import { ScatterplotLayer, TextLayer, PathLayer, IconLayer } from '@deck.gl/layers';
import { ALTURA_SEDE, ALTURA_ESCRITORIO, atlasPinos } from '@/lib/icones/pinosSebrae';
import { ALTURA_PINO_IG, COR_IP, COR_DO, atlasPinosIG } from '@/lib/icones/pinosIG';
import { PathStyleExtension } from '@deck.gl/extensions';
import { BIOMAS } from '@/lib/dados/biomas';
import { BASE, DIM, PRANCHA, expressaoCor, expressaoHachura, expressaoHachuraSetor, hexParaRgb } from '@/lib/escalas';
import { SETORES_DESTAQUE } from '@/lib/dados/destaques';
import { geo } from '@/lib/geo';

const BRASIL = [
  [-74.2, -33.9],
  [-34.6, 5.4],
];
const TRANSP = 'rgba(0,0,0,0)';
// valor do indicador → feature-state: número (escala), texto (categoria) ou
// objeto { cat, forte } (Destaques: setor de destaque e hachura quando forte)
const estadoDe = (v) =>
  v && typeof v === 'object' ? { cat: v.cat, v: null, forte: !!v.forte } : typeof v === 'string' ? { cat: v, v: null, forte: false } : { v, cat: null, forte: false };

const Mapa = forwardRef(function Mapa(
  { tema, modo, ufsGeo, centros, uf, municipio, camadas, valoresUF, valoresMun, classesUF, classesMun, rotulosUF, sebrae, prancha, onHover, onSelecionarUF, onSelecionarMunicipio, apiRef, destaque, onModo, onDestacar },
  ref,
) {
  const el = useRef(null);
  const mapRef = useRef(null);
  const deckRef = useRef(null);
  const hoverRef = useRef(null); // {source, id}
  const [pronto, setPronto] = useState(false);
  const [ctrlModo, setCtrlModo] = useState(null);
  const [, setTick] = useState(0); // re-render da prancha ao mover a câmera
  const cb = useRef({});
  cb.current = { onHover, onSelecionarUF, onSelecionarMunicipio, uf, camadas };

  /* ------------------------------------------------ criação do mapa */
  useEffect(() => {
    const map = new maplibregl.Map({
      container: el.current,
      style: {
        version: 8,
        sources: {},
        layers: [{ id: 'fundo', type: 'background', paint: { 'background-color': 'rgba(0,0,0,0)' } }],
      },
      bounds: BRASIL,
      fitBoundsOptions: { padding: pad() },
      renderWorldCopies: false,
      attributionControl: false,
      dragRotate: false,
      pitchWithRotate: false,
      maxZoom: 11,
      minZoom: 2.5,
      // a página rola: o zoom pela roda do mouse pede Ctrl/⌘ e, no celular, dois dedos
      cooperativeGestures: true,
      locale: {
        'CooperativeGesturesHandler.WindowsHelpText': 'Use Ctrl + rolagem para aproximar ou afastar o mapa',
        'CooperativeGesturesHandler.MacHelpText': 'Use ⌘ + rolagem para aproximar ou afastar o mapa',
        'CooperativeGesturesHandler.MobileHelpText': 'Use dois dedos para mover o mapa',
        'NavigationControl.ZoomIn': 'Aproximar',
        'NavigationControl.ZoomOut': 'Afastar',
        'FullscreenControl.Enter': 'Tela cheia',
        'FullscreenControl.Exit': 'Sair da tela cheia',
      },
    });
    map.touchZoomRotate.disableRotation();
    map.addControl(new maplibregl.AttributionControl({ compact: true, customAttribution: 'Malhas: IBGE · Biomas: IBGE/geobr (IPEA)' }), 'bottom-right');
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'bottom-right');
    map.addControl(new maplibregl.FullscreenControl({ container: el.current.closest('[data-mapa-area]') || el.current }), 'bottom-right');
    // modos de visualização, na mesma coluna dos controles de zoom (acima deles)
    map.addControl(
      {
        onAdd: () => {
          const d = document.createElement('div');
          d.className = 'maplibregl-ctrl maplibregl-ctrl-group ctrl-modo';
          d.setAttribute('role', 'group');
          d.setAttribute('aria-label', 'Visualização');
          setCtrlModo(d);
          return d;
        },
        onRemove: () => setCtrlModo(null),
      },
      'bottom-right',
    );

    map.on('load', () => {
      // hachura (prancha): diagonal 45°, em duas versões — listras escuras e brancas (para fundos escuros)
      const listras = (nome, cor) => {
        const c = document.createElement('canvas');
        c.width = c.height = 8;
        const g = c.getContext('2d');
        g.strokeStyle = cor;
        g.lineWidth = 1.1;
        g.beginPath();
        g.moveTo(0, 8);
        g.lineTo(8, 0);
        g.moveTo(-2, 2);
        g.lineTo(2, -2);
        g.moveTo(6, 10);
        g.lineTo(10, 6);
        g.stroke();
        map.addImage(nome, { width: 8, height: 8, data: g.getImageData(0, 0, 8, 8).data });
      };
      listras('hachura', 'rgba(20,20,24,0.6)');
      listras('hachura-clara', 'rgba(255,255,255,0.85)');
      // destaques setoriais: hachura cruzada tom sobre tom, na cor definida para cada setor.
      // A trama aparece mais que a listra simples sem precisar de mais contraste, e não compete com as
      // divisas dos municípios (linhas soltas). Desenhada em 2x para ficar nítida em telas de alta densidade.
      const cruzada = (nome, cor) => {
        const n = 8; // lado do ladrilho, em px de tela
        const k = 2; // densidade de pixels
        const c = document.createElement('canvas');
        c.width = c.height = n * k;
        const g = c.getContext('2d');
        g.scale(k, k);
        g.strokeStyle = cor;
        g.lineWidth = 0.85; // fina, para não esconder as divisas dos estados no zoom afastado
        g.beginPath();
        // "/" e "\" com os cantos repetidos, para o ladrilho emendar sem costura
        for (const [x1, y1, x2, y2] of [
          [0, n, n, 0], [-2, 2, 2, -2], [n - 2, n + 2, n + 2, n - 2],
          [0, 0, n, n], [-2, n - 2, 2, n + 2], [n - 2, -2, n + 2, 2],
        ]) {
          g.moveTo(x1, y1);
          g.lineTo(x2, y2);
        }
        g.stroke();
        map.addImage(nome, { width: n * k, height: n * k, data: g.getImageData(0, 0, n * k, n * k).data }, { pixelRatio: k });
      };
      for (const st of SETORES_DESTAQUE) cruzada(`hachura-${st.id}`, st.hachura);

      map.addSource('ufs', { type: 'geojson', data: geo('ufs.json'), promoteId: 'cod' });
      map.addSource('mun-br', { type: 'geojson', data: { type: 'FeatureCollection', features: [] }, promoteId: 'cod', tolerance: 0.6 });
      map.addSource('mun-uf', { type: 'geojson', data: { type: 'FeatureCollection', features: [] }, promoteId: 'cod' });
      map.addSource('biomas', { type: 'geojson', data: geo('biomas.json') });

      const hover = (src) => ({
        id: `${src}-hover`,
        type: 'fill',
        source: src,
        paint: { 'fill-color': '#4A4542', 'fill-opacity': ['case', ['boolean', ['feature-state', 'hover'], false], 0.16, 0] },
      });
      // sufixo '' = listras escuras, 'clara' = brancas, ou o id de um setor (listras na cor do setor)
      const hach = (src, sufixo = '') => ({
        id: `${src}-hachura${sufixo ? `-${sufixo}` : ''}`,
        type: 'fill',
        source: src,
        layout: { visibility: 'none' },
        paint: { 'fill-pattern': sufixo ? `hachura-${sufixo}` : 'hachura', 'fill-opacity': 0 },
      });

      map.addLayer({ id: 'ufs-fill', type: 'fill', source: 'ufs', paint: { 'fill-color': BASE } });
      map.addLayer(hach('ufs'));
      for (const suf of ['clara', ...SETORES_DESTAQUE.map((st) => st.id)]) map.addLayer(hach('ufs', suf));
      map.addLayer({ id: 'mun-br-fill', type: 'fill', source: 'mun-br', layout: { visibility: 'none' }, paint: { 'fill-color': BASE } });
      map.addLayer(hach('mun-br'));
      for (const suf of ['clara', ...SETORES_DESTAQUE.map((st) => st.id)]) map.addLayer(hach('mun-br', suf));
      map.addLayer({ id: 'mun-uf-fill', type: 'fill', source: 'mun-uf', layout: { visibility: 'none' }, paint: { 'fill-color': BASE } });
      map.addLayer(hach('mun-uf'));
      for (const suf of ['clara', ...SETORES_DESTAQUE.map((st) => st.id)]) map.addLayer(hach('mun-uf', suf));
      map.addLayer(hover('ufs'));
      map.addLayer(hover('mun-br'));
      map.addLayer(hover('mun-uf'));
      map.addLayer({ id: 'mun-br-line', type: 'line', source: 'mun-br', layout: { visibility: 'none' }, paint: { 'line-color': '#ffffff', 'line-width': ['interpolate', ['linear'], ['zoom'], 3, 0.15, 6, 0.5], 'line-opacity': 0.85 } });
      map.addLayer({ id: 'mun-uf-line', type: 'line', source: 'mun-uf', layout: { visibility: 'none' }, paint: { 'line-color': '#ffffff', 'line-width': ['interpolate', ['linear'], ['zoom'], 4, 0.4, 8, 1] } });
      map.addLayer({
        id: 'biomas-fill',
        type: 'fill',
        source: 'biomas',
        layout: { visibility: 'none' },
        paint: { 'fill-color': ['match', ['get', 'id'], ...BIOMAS.flatMap((b) => [b.id, b.cor]), '#999'], 'fill-opacity': 0.16 },
      });
      map.addLayer({
        id: 'biomas-line',
        type: 'line',
        source: 'biomas',
        layout: { visibility: 'none', 'line-join': 'round' },
        paint: { 'line-color': ['match', ['get', 'id'], ...BIOMAS.flatMap((b) => [b.id, b.cor]), '#999'], 'line-width': 1.6, 'line-dasharray': [2, 1.5] },
      });
      map.addLayer({ id: 'ufs-line', type: 'line', source: 'ufs', layout: { 'line-join': 'round' }, paint: { 'line-color': '#ffffff', 'line-width': ['interpolate', ['linear'], ['zoom'], 3, 1.1, 7, 2.4] } });
      // destaque de programa Sebrae (municípios participantes)
      for (const src of ['mun-uf', 'mun-br']) {
        map.addLayer({ id: `prog-${src}-dim`, type: 'fill', source: src, layout: { visibility: 'none' }, filter: ['!', ['in', ['get', 'cod'], ['literal', []]]], paint: { 'fill-color': '#ffffff', 'fill-opacity': 0.62 } });
        map.addLayer({ id: `prog-${src}-fill`, type: 'fill', source: src, layout: { visibility: 'none' }, filter: ['in', ['get', 'cod'], ['literal', []]], paint: { 'fill-color': '#D81E5B', 'fill-opacity': 0.88 } });
        map.addLayer({ id: `prog-${src}-line`, type: 'line', source: src, layout: { visibility: 'none' }, filter: ['in', ['get', 'cod'], ['literal', []]], paint: { 'line-color': '#D81E5B', 'line-width': src === 'mun-uf' ? 1.4 : 0.7 } });
        // limites de todos os municípios sobre o fundo cinza (visão de todas as IGs)
        map.addLayer({ id: `prog-${src}-limites`, type: 'line', source: src, layout: { visibility: 'none', 'line-join': 'round' }, paint: { 'line-color': '#ffffff', 'line-width': src === 'mun-uf' ? 0.9 : ['interpolate', ['linear'], ['zoom'], 3, 0.35, 7, 0.9] } });
      }
      // área da Indicação Geográfica em foco, com a malha detalhada do estado (nítida no zoom)
      map.addSource('ig-det', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      map.addLayer({ id: 'ig-det-fill', type: 'fill', source: 'ig-det', paint: { 'fill-color': '#8A9136', 'fill-opacity': 0.92 } });
      map.addLayer({ id: 'ig-det-line', type: 'line', source: 'ig-det', paint: { 'line-color': '#ffffff', 'line-width': 0.8, 'line-opacity': 0.9 } });
      map.addLayer({ id: 'mun-sel-line', type: 'line', source: 'mun-uf', filter: ['==', ['get', 'cod'], -1], paint: { 'line-color': '#232122', 'line-width': 2 } });
      map.addLayer({ id: 'uf-sel-line', type: 'line', source: 'ufs', filter: ['==', ['get', 'uf'], ''], paint: { 'line-color': '#232122', 'line-width': 1.6 } });
      // destaques: o contorno da seleção fica amarelo, como o seletor da prancha, sobre o contorno escuro
      // (que vira um filete de contraste por baixo)
      map.addLayer({ id: 'mun-sel-amarelo', type: 'line', source: 'mun-uf', layout: { visibility: 'none' }, filter: ['==', ['get', 'cod'], -1], paint: { 'line-color': PRANCHA.amarelo, 'line-width': 2 } });
      map.addLayer({ id: 'uf-sel-amarelo', type: 'line', source: 'ufs', layout: { visibility: 'none' }, filter: ['==', ['get', 'uf'], ''], paint: { 'line-color': PRANCHA.amarelo, 'line-width': 1.8 } });

      const deck = new MapboxOverlay({ interleaved: false, layers: [], getCursor: ({ isHovering }) => (isHovering ? 'pointer' : '') });
      map.addControl(deck);
      deckRef.current = deck;

      /* ---------------- interação */
      const interativas = () => ['mun-uf-fill', 'mun-br-fill', 'ufs-fill'].filter((l) => map.getLayoutProperty(l, 'visibility') !== 'none');
      const limparHover = () => {
        if (hoverRef.current) map.setFeatureState(hoverRef.current, { hover: false });
        hoverRef.current = null;
      };
      map.on('mousemove', (e) => {
        const f = map.queryRenderedFeatures(e.point, { layers: interativas() })[0];
        if (!f || f.id == null) {
          limparHover();
          map.getCanvas().style.cursor = '';
          cb.current.onHover(null);
          return;
        }
        // UF selecionada no modo municipal fica "transparente": o hover vale para o município
        if (f.source === 'ufs' && cb.current.uf === f.properties.uf && cb.current.camadas.municipais) return;
        const alvo = { source: f.source, id: f.id };
        if (!hoverRef.current || hoverRef.current.source !== alvo.source || hoverRef.current.id !== alvo.id) {
          limparHover();
          map.setFeatureState(alvo, { hover: true });
          hoverRef.current = alvo;
        }
        map.getCanvas().style.cursor = 'pointer';
        cb.current.onHover({ tipo: f.source === 'ufs' ? 'uf' : 'mun', id: f.source === 'ufs' ? f.properties.uf : f.properties.cod, uf: f.properties.uf, x: e.point.x, y: e.point.y });
      });
      map.on('mouseout', () => {
        limparHover();
        cb.current.onHover(null);
      });
      map.on('click', (e) => {
        // o toque num pino de IG é tratado pela camada do deck.gl (abre a IG), não seleciona o município
        if (deckRef.current?.pickObject?.({ x: e.point.x, y: e.point.y, radius: 2, layerIds: ['igs'] })) return;
        const f = map.queryRenderedFeatures(e.point, { layers: interativas() })[0];
        if (!f) return;
        if (f.source === 'ufs') {
          if (f.properties.uf !== cb.current.uf) cb.current.onSelecionarUF(f.properties.uf);
        } else cb.current.onSelecionarMunicipio(f.properties.cod, f.properties.uf);
      });
      let raf = 0;
      map.on('move', () => {
        cancelAnimationFrame(raf);
        raf = requestAnimationFrame(() => setTick((t) => t + 1));
      });
      setPronto(true);
    });

    mapRef.current = map;
    if (process.env.NODE_ENV !== 'production') window.__mapa = map; // depuração
    return () => map.remove();
  }, []);

  // next/dynamic não repassa `ref`, por isso a API imperativa também vai por `apiRef`
  useImperativeHandle(apiRef || ref, () => ({
    brasil: () => mapRef.current?.fitBounds(BRASIL, { padding: pad(), duration: 800 }),
    enquadrar: (b, opts = {}) => mapRef.current?.fitBounds(b, { padding: pad(opts.lado), duration: 900, maxZoom: opts.maxZoom ?? 8 }),
    project: (lnglat) => mapRef.current?.project(lnglat),
    zoom: () => mapRef.current?.getZoom(),
    map: () => mapRef.current,
  }));
  const pad = (lado) => {
    const w = el.current?.clientWidth || 800;
    const base = Math.max(24, Math.min(60, w * 0.05));
    return { top: base + 80, bottom: base + 20, left: base, right: base + (lado === 'direita' ? Math.min(330, w * 0.4) : 0) };
  };

  /* ------------------------------------------------ carga sob demanda */
  const munBR = camadas.municipais && !uf;
  const munUF = camadas.municipais && !!uf;
  useEffect(() => {
    if (!pronto || !munBR) return;
    const src = mapRef.current.getSource('mun-br');
    if (!src._carregado) {
      src.setData(geo('municipios-br.json'));
      src._carregado = true;
    }
  }, [pronto, munBR]);
  useEffect(() => {
    if (!pronto) return;
    const src = mapRef.current.getSource('mun-uf');
    if (uf && src._uf !== uf) {
      src.setData(geo(`municipios/${uf}.json`));
      src._uf = uf;
    }
  }, [pronto, uf]);

  /* ------------------------------------------------ valores → feature-state */
  useEffect(() => {
    if (!pronto || !valoresUF) return;
    const map = mapRef.current;
    for (const [sigla, v] of valoresUF) {
      const cod = centros[sigla]?.cod;
      if (cod) map.setFeatureState({ source: 'ufs', id: cod }, estadoDe(v));
    }
  }, [pronto, valoresUF, centros]);
  useEffect(() => {
    if (!pronto || !valoresMun) return;
    const map = mapRef.current;
    for (const [cod, v] of valoresMun) {
      const st = estadoDe(v);
      if (munBR) map.setFeatureState({ source: 'mun-br', id: cod }, st);
      if (uf) map.setFeatureState({ source: 'mun-uf', id: cod }, st);
    }
  }, [pronto, valoresMun, munBR, uf]);

  /* ------------------------------------------------ estilos e visibilidade */
  useEffect(() => {
    if (!pronto) return;
    const map = mapRef.current;
    const prancha = modo === 'destaques';
    const vis = (id, on) => map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
    const fundoUF = prancha ? PRANCHA.dim : DIM;

    // UFs
    let corUF;
    if (munBR) corUF = fundoUF;
    else if (munUF) corUF = ['case', ['==', ['get', 'uf'], uf], TRANSP, fundoUF];
    else corUF = expressaoCor(classesUF, { base: prancha ? PRANCHA.base : BASE });
    map.setPaintProperty('ufs-fill', 'fill-color', corUF);

    // municípios
    if (classesMun) {
      const e = expressaoCor(classesMun, { base: prancha ? PRANCHA.base : BASE });
      map.setPaintProperty('mun-br-fill', 'fill-color', e);
      map.setPaintProperty('mun-uf-fill', 'fill-color', e);
    }
    vis('mun-br-fill', munBR);
    vis('mun-br-line', munBR);
    vis('mun-br-hover', munBR);
    vis('mun-uf-fill', munUF);
    vis('mun-uf-line', munUF);
    vis('mun-uf-hover', munUF);
    vis('mun-sel-line', munUF);

    // hachura no quintil superior (prancha): escura ou branca, conforme o contraste com o preenchimento
    const opacidade = camadas.sebrae || camadas.bioma ? 0.55 : 1;
    for (const sufixo of ['', '-clara']) {
      const tom = sufixo ? 'clara' : 'escura';
      vis(`ufs-hachura${sufixo}`, prancha && !munBR && !munUF);
      vis(`mun-br-hachura${sufixo}`, prancha && munBR);
      vis(`mun-uf-hachura${sufixo}`, prancha && munUF);
      if (prancha) {
        if (classesUF) map.setPaintProperty(`ufs-hachura${sufixo}`, 'fill-opacity', expressaoHachura(classesUF, tom, { opacidade }));
        if (classesMun) {
          map.setPaintProperty(`mun-br-hachura${sufixo}`, 'fill-opacity', expressaoHachura(classesMun, tom, { opacidade }));
          map.setPaintProperty(`mun-uf-hachura${sufixo}`, 'fill-opacity', expressaoHachura(classesMun, tom, { opacidade }));
        }
      }
    }
    // destaques setoriais: uma camada de hachura por setor, cada uma com as listras na cor do setor
    for (const { id } of SETORES_DESTAQUE) {
      vis(`ufs-hachura-${id}`, prancha && !munBR && !munUF);
      vis(`mun-br-hachura-${id}`, prancha && munBR);
      vis(`mun-uf-hachura-${id}`, prancha && munUF);
      if (prancha) {
        map.setPaintProperty(`ufs-hachura-${id}`, 'fill-opacity', expressaoHachuraSetor(classesUF, id));
        map.setPaintProperty(`mun-br-hachura-${id}`, 'fill-opacity', expressaoHachuraSetor(classesMun, id));
        map.setPaintProperty(`mun-uf-hachura-${id}`, 'fill-opacity', expressaoHachuraSetor(classesMun, id));
      }
    }

    // camadas do controle
    vis('ufs-line', camadas.limites);
    vis('biomas-fill', camadas.bioma);
    vis('biomas-line', camadas.bioma);
    map.setFilter('uf-sel-line', ['==', ['get', 'uf'], uf && !munUF ? uf : '']);
    map.setFilter('mun-sel-line', ['==', ['get', 'cod'], municipio ?? -1]);
    map.setFilter('uf-sel-amarelo', ['==', ['get', 'uf'], uf && !munUF ? uf : '']);
    map.setFilter('mun-sel-amarelo', ['==', ['get', 'cod'], municipio ?? -1]);
    vis('uf-sel-amarelo', prancha);
    vis('mun-sel-amarelo', prancha && munUF);
    map.setPaintProperty('uf-sel-line', 'line-width', prancha ? 4.2 : 1.6);
    map.setPaintProperty('mun-sel-line', 'line-width', prancha ? 4.5 : 2);
    map.setPaintProperty('uf-sel-line', 'line-color', prancha ? 'rgba(20,20,24,0.55)' : '#232122');
    map.setPaintProperty('mun-sel-line', 'line-color', prancha ? 'rgba(20,20,24,0.55)' : '#232122');
  }, [pronto, modo, uf, municipio, camadas, classesUF, classesMun, munBR, munUF]);

  /* ------------------------------------------------ transparência: com pinos do Sebrae ou biomas ligados,
     as cores do indicador ficam translúcidas para os pinos e as linhas dos biomas se destacarem */
  useEffect(() => {
    if (!pronto) return;
    const map = mapRef.current;
    const realce = camadas.sebrae || camadas.bioma;
    for (const l of ['ufs-fill', 'mun-br-fill', 'mun-uf-fill']) {
      map.setPaintProperty(l, 'fill-opacity-transition', { duration: 400 });
      map.setPaintProperty(l, 'fill-opacity', realce ? 0.55 : 1);
    }
  }, [pronto, camadas.sebrae, camadas.bioma]);

  /* ------------------------------------------------ destaque de programa */
  useEffect(() => {
    if (!pronto) return;
    const map = mapRef.current;
    const filtro = ['in', ['get', 'cod'], ['literal', destaque?.cods || []]];
    for (const src of ['mun-uf', 'mun-br']) {
      const on = !!destaque && (src === 'mun-uf' ? munUF : munBR);
      for (const t of ['fill', 'line']) {
        const id = `prog-${src}-${t}`;
        map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
        map.setFilter(id, filtro);
        if (destaque) map.setPaintProperty(id, `${t}-color`, destaque.cor);
      }
      map.setLayoutProperty(`prog-${src}-dim`, 'visibility', on ? 'visible' : 'none');
      map.setFilter(`prog-${src}-dim`, ['!', filtro]);
      // todas as IGs: em vez do véu claro sobre o indicador, o mapa cinza padrão com os limites municipais
      const cinza = on && !!destaque?.igs;
      map.setPaintProperty(`prog-${src}-dim`, 'fill-color', cinza ? DIM : '#ffffff');
      map.setPaintProperty(`prog-${src}-dim`, 'fill-opacity', cinza ? 1 : 0.62);
      map.setPaintProperty(`prog-${src}-fill`, 'fill-opacity', cinza ? 1 : 0.88);
      map.setLayoutProperty(`prog-${src}-limites`, 'visibility', cinza ? 'visible' : 'none');
    }
  }, [pronto, destaque, munUF, munBR]);

  /* ------------------------------------------------ foco: zoom e marcador da Indicação Geográfica */
  const focoRef = useRef({ marcador: null, raiz: null, camera: null, id: null });
  useEffect(() => {
    if (!pronto) return;
    const map = mapRef.current;
    const f = focoRef.current;
    const foco = destaque?.foco;
    const limpar = () => {
      f.raiz?.unmount();
      f.marcador?.remove();
      f.marcador = null;
      f.raiz = null;
    };
    const det = map.getSource('ig-det');
    if (!foco) {
      limpar();
      det?.setData({ type: 'FeatureCollection', features: [] });
      if (f.camera) {
        // volta ao enquadramento de antes da IG; se o estado mudou nesse meio-tempo, enquadra o estado atual
        if (f.camera.uf === uf) map.easeTo({ center: f.camera.center, zoom: f.camera.zoom, duration: 900 });
        else map.fitBounds(uf && centros?.[uf]?.b ? centros[uf].b : BRASIL, { padding: pad(), duration: 900, maxZoom: 8 });
        f.camera = null;
      }
      f.id = null;
      return;
    }
    if (f.id === destaque.id) return;
    f.id = destaque.id;
    limpar();
    det?.setData({ type: 'FeatureCollection', features: [] });
    const cods = new Set(destaque.cods);
    const idAtual = destaque.id;
    Promise.all((foco.ufs || []).map((u) => fetch(geo(`municipios/${u}.json`)).then((r) => r.json()).catch(() => null))).then((arqs) => {
      if (focoRef.current.id !== idAtual) return;
      const features = arqs.filter(Boolean).flatMap((a) => a.features.filter((x) => cods.has(x.properties.cod)));
      det?.setData({ type: 'FeatureCollection', features });
    });
    if (!f.camera) f.camera = { center: map.getCenter(), zoom: map.getZoom(), uf };

    // enquadramento: municípios da IG (ou os estados, se a IG não tiver a lista de municípios)
    let b = null;
    const somar = (x0, y0, x1, y1) => {
      b = b ? [Math.min(b[0], x0), Math.min(b[1], y0), Math.max(b[2], x1), Math.max(b[3], y1)] : [x0, y0, x1, y1];
    };
    for (const [x, y] of foco.pontos) somar(x, y, x, y);
    if (!b) for (const u of foco.ufs || []) if (centros?.[u]?.b) somar(...centros[u].b.flat());
    if (!b) return;
    const folga = 0.3; // graus: um município sozinho não vira um ponto colado na borda
    const caixa = [
      [b[0] - folga, b[1] - folga],
      [b[2] + folga, b[3] + folga],
    ];
    // na visão Brasil a malha municipal é a simplificada: zoom até 7,5; dentro de um estado (malha detalhada), até 9
    map.fitBounds(caixa, { padding: { ...pad(), top: pad().top + 90 }, maxZoom: uf ? 9 : 7.5, duration: 1200 });

    // marcador: foto redonda da IG (ou o selo) e o nome
    const centro = foco.pontos.length ? [foco.pontos.reduce((a, p) => a + p[0], 0) / foco.pontos.length, foco.pontos.reduce((a, p) => a + p[1], 0) / foco.pontos.length] : [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];
    // o MapLibre posiciona o elemento externo com transform; a animação fica no interno
    const elem = document.createElement('div');
    const interno = document.createElement('div');
    interno.className = 'ig-marcador';
    elem.appendChild(interno);
    const raiz = createRoot(interno);
    const foto = fotoIG(foco.numero);
    raiz.render(
      <>
        <span className="ig-marcador__foto">{foto ? <img src={asset(foto)} alt="" /> : <KitSvg nome="Ativo_57" size={34} />}</span>
        <span className="ig-marcador__nome">{foco.produto}</span>
      </>,
    );
    f.raiz = raiz;
    f.marcador = new maplibregl.Marker({ element: elem, anchor: 'bottom' }).setLngLat(centro).addTo(map);
    elem.setAttribute('role', 'img');
    elem.setAttribute('aria-label', `Indicação Geográfica ${foco.nome} (${foco.produto})`);
    elem.style.pointerEvents = 'none';
  }, [pronto, destaque, centros, uf]);

  /* ------------------------------------------------ todas as IGs: pino com o selo (IP verde, DO azul); tocar abre a IG */
  const onDestacarRef = useRef(onDestacar);
  onDestacarRef.current = onDestacar;
  const igs = destaque?.igs?.length ? destaque.igs : null;
  const [pinosIG, setPinosIG] = useState(null);
  useEffect(() => {
    if (igs && !pinosIG) atlasPinosIG().then(setPinosIG).catch(() => setPinosIG(null));
  }, [igs, pinosIG]);

  /* ------------------------------------------------ Deck.gl: Sebrae, siglas e prancha */
  const [pinos, setPinos] = useState(null);
  // pulso dos pinos (halo que cresce e se apaga); parado para quem prefere menos movimento
  const [tempo, setTempo] = useState(0);
  const semMovimento = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const pulsando = camadas.sebrae || !!igs;
  useEffect(() => {
    if (!pulsando || semMovimento) return;
    let id;
    let ultimo = 0;
    const passo = (t) => {
      if (t - ultimo > 33) {
        ultimo = t;
        setTempo(t);
      }
      id = requestAnimationFrame(passo);
    };
    id = requestAnimationFrame(passo);
    return () => cancelAnimationFrame(id);
  }, [pulsando, semMovimento]);
  useEffect(() => {
    atlasPinos().then(setPinos).catch(() => setPinos(null));
  }, []);
  useEffect(() => {
    if (!pronto || !deckRef.current) return;
    const layers = [];

    if (prancha) layers.push(...prancha.camadasDeck);

    if (camadas.sebrae && sebrae && pinos) {
      const CICLO = 2200; // ms
      const fase = (d) => (semMovimento ? 0.35 : ((tempo + (d.fase ?? 0) * CICLO) % CICLO) / CICLO);
      layers.push(
        new ScatterplotLayer({
          id: 'sebrae-pulso',
          data: sebrae,
          getPosition: (d) => d.pos,
          radiusUnits: 'pixels',
          getRadius: (d) => (d.sede ? 5 : 3.5) + fase(d) * (d.sede ? 13 : 9),
          getFillColor: (d) => [...({ sede: [42, 79, 218], escritorio: [255, 128, 200], parceiro: [61, 130, 79] }[d.icone] || (d.sede ? [42, 79, 218] : [255, 128, 200])), Math.round(110 * (1 - fase(d)))],
          stroked: false,
          pickable: false,
          updateTriggers: { getRadius: tempo, getFillColor: tempo },
        }),
      );
      layers.push(
        new IconLayer({
          id: 'sebrae',
          // já vem ordenado: parceiros por baixo, salas, agências por cima
          data: sebrae,
          getPosition: (d) => d.pos,
          iconAtlas: pinos.atlas,
          iconMapping: pinos.mapping,
          getIcon: (d) => d.icone || (d.sede ? 'sede' : 'escritorio'),
          getSize: (d) => (d.sede ? ALTURA_SEDE : ALTURA_ESCRITORIO),
          sizeUnits: 'pixels',
          pickable: true,
          onHover: (i) => cb.current.onHover(i.object ? { tipo: 'sebrae', id: i.object.id, obj: i.object, x: i.x, y: i.y } : null),
        }),
      );
    }

    // indicações geográficas: mesmo pulso dos pontos do Sebrae; DO por cima das IP
    if (igs && pinosIG) {
      const CICLO = 2200;
      const fase = (d) => (semMovimento ? 0.35 : ((tempo + d.fase * CICLO) % CICLO) / CICLO);
      const rgbIP = hexParaRgb(COR_IP);
      const rgbDO = hexParaRgb(COR_DO);
      const dados = igs
        .map((d, i) => ({ ...d, fase: ((i * 0.618) % 1) }))
        .sort((a, b) => (a.especie === b.especie ? b.pos[1] - a.pos[1] : a.especie === 'DO' ? 1 : -1));
      layers.push(
        new ScatterplotLayer({
          id: 'igs-pulso',
          data: dados,
          getPosition: (d) => d.pos,
          radiusUnits: 'pixels',
          getRadius: (d) => 5 + fase(d) * 13,
          getFillColor: (d) => [...(d.especie === 'DO' ? rgbDO : rgbIP), Math.round(120 * (1 - fase(d)))],
          stroked: false,
          pickable: false,
          updateTriggers: { getRadius: tempo, getFillColor: tempo },
        }),
        new IconLayer({
          id: 'igs',
          data: dados,
          getPosition: (d) => d.pos,
          iconAtlas: pinosIG.atlas,
          iconMapping: pinosIG.mapping,
          getIcon: (d) => (d.especie === 'DO' ? 'DO' : 'IP'),
          getSize: ALTURA_PINO_IG,
          sizeUnits: 'pixels',
          pickable: true,
          onHover: (i) => cb.current.onHover(i.object ? { tipo: 'ig', id: i.object.id, obj: i.object, x: i.x, y: i.y } : null),
          onClick: (i) => {
            if (!i.object) return false;
            cb.current.onHover(null);
            onDestacarRef.current?.(i.object.id);
            return true;
          },
        }),
      );
    }

    if (rotulosUF?.length) {
      layers.push(
        new TextLayer({
          id: 'siglas',
          data: rotulosUF,
          getPosition: (d) => d.pos,
          getText: (d) => d.texto,
          getColor: (d) => d.cor,
          getSize: 10,
          sizeUnits: 'pixels',
          fontFamily: 'Lato, Inter, sans-serif',
          fontWeight: 900,
          characterSet: 'auto',
          getTextAnchor: 'middle',
          getAlignmentBaseline: 'center',
          // contorno escuro só quando a sigla é branca sobre o mapa todo colorido (Brasil por município)
          fontSettings: { sdf: true },
          outlineWidth: rotulosUF.some((d) => d.halo) ? 3 : 0,
          outlineColor: [20, 20, 24, 170],
        }),
      );
    }
    deckRef.current.setProps({ layers });
  }, [pronto, camadas.sebrae, sebrae, rotulosUF, prancha, pinos, tempo, semMovimento, igs, pinosIG]);

  const map = mapRef.current;
  return (
    <div className="absolute inset-0">
      <div ref={el} className="absolute inset-0" aria-label="Mapa do Brasil" role="region" />
      {pronto && prancha?.html && map ? prancha.html((ll) => map.project(ll)) : null}
      {ctrlModo &&
        createPortal(
          <>
            {[
              { id: 'coropletico', rotulo: 'Coroplético', icone: 'coropletico' },
              { id: 'destaques', rotulo: 'Destaques setoriais', icone: 'recentrar' },
            ].map((o) => (
              <button
                key={o.id}
                type="button"
                aria-pressed={modo === o.id}
                aria-label={o.rotulo}
                data-rotulo={o.rotulo}
                onClick={() => onModo?.(o.id)}
                className="ctrl-modo__btn"
              >
                <Icon name={o.icone} size={18} />
              </button>
            ))}
          </>,
          ctrlModo,
        )}
    </div>
  );
});

export default Mapa;
export { PathLayer, TextLayer, ScatterplotLayer, PathStyleExtension, hexParaRgb };
