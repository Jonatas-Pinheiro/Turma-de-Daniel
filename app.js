import { initializeApp } from 'https://www.gstatic.com/firebasejs/13.5.0/firebase-app.js';
import { getAuth, signInAnonymously } from 'https://www.gstatic.com/firebasejs/13.5.0/firebase-auth.js';
import { getFirestore, doc, collection, getDoc, getDocs, addDoc, setDoc, deleteDoc, Bytes, updateDoc, writeBatch, onSnapshot, query, orderBy, where, arrayUnion, arrayRemove, serverTimestamp } from 'https://www.gstatic.com/firebasejs/13.5.0/firebase-firestore.js';

const app = initializeApp({
  apiKey: 'AIzaSyDWrJt2i1WbkYU04cXm-DuH2f1zXU9lzTY',
  authDomain: 'turma-de-daniel.firebaseapp.com',
  projectId: 'turma-de-daniel',
  appId: '1:675775902242:web:d3be7aa641c3fec324107b'
});
const auth = getAuth(app), db = getFirestore(app);
const $ = s => document.querySelector(s);
const enc = new TextEncoder(), dec = new TextDecoder();
const b64 = buf => { let s = ''; for (const b of new Uint8Array(buf)) s += String.fromCharCode(b); return btoa(s); };
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const el = (tag, props = {}) => Object.assign(document.createElement(tag), props);
const salvos = JSON.parse(localStorage.turmaGrupos || '[]');
const abertos = new Map();
let atual = null, gravador = null;
const chavesSalvas = JSON.parse(localStorage.turmaChaves || '{}');
const fotosGrupos = JSON.parse(localStorage.turmaFotos || '{}');
const CELULAR = '(max-width:700px), (pointer:coarse) and (orientation:portrait) and (width:980px)';

// A senha nunca sai do navegador: metade vira chave AES, metade prova o acesso.
async function derivar(grupo, senha) {
  const base = await crypto.subtle.importKey('raw', enc.encode(senha), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', iterations: 310000,
    salt: enc.encode('turma:' + grupo.toLowerCase()) }, base, 512);
  return abrirChaves(new Uint8Array(bits));
}

const ref = (g, ...p) => doc(db, 'grupos', g.id, ...p);
const msgs = g => collection(db, 'grupos', g.id, 'msgs');

async function conectar(g, acao) {
  await auth.authStateReady();
  g.eu = (auth.currentUser || (await signInAnonymously(auth)).user).uid;
  const meu = ref(g, 'membros', g.eu), dados = { nome: g.nome, prova: g.auth };
  if (acao === 'criar') {
    const lote = writeBatch(db);
    lote.set(ref(g), { admin: g.eu, membros: [g.eu], pedido: null });
    lote.set(ref(g, 'privado', 'chave'), { prova: g.auth });
    lote.set(meu, dados);
    await lote.commit().catch(() => { throw new Error('Não foi possível criar. O nome já pode estar em uso.'); });
    return;
  }
  const existente = await getDoc(meu);
  if (existente.exists()) {
    if (existente.data().prova !== g.auth) throw new Error('Grupo ou senha incorretos.');
    return;
  }
  const lote = writeBatch(db);
  lote.set(meu, dados);
  lote.update(ref(g), { membros: arrayUnion(g.eu) });
  await lote.commit().catch(() => { throw new Error('Grupo ou senha incorretos.'); });
}

function ouvir(g) {
  const falhou = e => console.error(e);
  onSnapshot(collection(db, 'grupos', g.id, 'membros'), s => {
    s.forEach(d => g.membros[d.id] = d.data().nome);
    Promise.all(s.docs.map(async d => g.fotos[d.id] = await decifrar(g.chave, d.data().foto).catch(() => '')))
      .then(() => g.tela.querySelectorAll('b').forEach(b => pintarAutor(g, b)));
    if (g === atual) cabecalho();
  }, falhou);
  onSnapshot(ref(g), s => {
    Object.assign(g, { admin: s.data().admin, pedido: s.data().pedido });
    if (g === atual) cabecalho();
    decifrar(g.chave, s.data().foto).then(url => {
      fotosGrupos[g.grupo.toLowerCase()] = g.foto = url;
      localStorage.turmaFotos = JSON.stringify(fotosGrupos);
      lista();
      if (g === atual) cabecalho();
    }).catch(console.error);
    if (!s.metadata.hasPendingWrites) apagarSeAprovado(g).catch(avisar);
  }, falhou);
  onSnapshot(query(msgs(g), orderBy('hora')), s => {
    const noFim = g.tela.scrollHeight - g.tela.scrollTop - g.tela.clientHeight < 80;
    for (const c of s.docChanges()) {
      const id = c.doc.id;
      if (c.type === 'removed') g.caixas.get(id)?.remove();
      const m = c.doc.data({ serverTimestamps: 'estimate' });
      if (c.type === 'added' || (c.type === 'modified' && m.apagada)) mostrar(g, id, m);
      if (c.type === 'added' && g.carregou && m.de !== g.eu) notificar(g, m).catch(console.error);
    }
    g.carregou = true;
    if (noFim) g.tela.scrollTop = g.tela.scrollHeight;
  }, falhou);
}

async function mostrar(g, id, m) {
  let caixa = g.caixas.get(id);
  if (!caixa) {
    caixa = el('div');
    g.caixas.set(id, caixa);
    g.tela.append(caixa);
  }
  caixa.className = 'msg' + (m.de === g.eu ? ' minha' : '') + (m.apagada ? ' apagada' : '');
  const autor = el('b');
  autor.dataset.de = m.de;
  pintarAutor(g, autor);
  const corpo = el('div');
  const hora = el('time', { textContent: m.hora.toDate().toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) });
  caixa.replaceChildren(autor, corpo, hora);
  if (m.apagada) return corpo.append('🚫 Mensagem apagada');
  const pontos = el('button', { className: 'pontos', textContent: '⋮', ariaLabel: 'Ações da mensagem' });
  caixa.append(pontos);
  let c;
  try {
    c = JSON.parse(dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(m.iv) }, g.chave, unb64(m.dados))));
    if (c.t === 'audio' && c.v.startsWith('data:audio/')) corpo.append(el('audio', { controls: true, src: c.v }));
    else if (c.t === 'midia') midia(g, corpo, c);
    else texto(corpo, String(c.v));
  } catch { corpo.append('Não foi possível abrir esta mensagem.'); }
  pontos.onclick = () => acoes(g, id, m, c);
  g.tela.scrollTop = g.tela.scrollHeight;
}

function acoes(g, id, m, c) {
  const d = $('#acoes');
  $('#copiar').hidden = c?.t !== 'texto';
  $('#excluir').hidden = m.de !== g.eu;
  d.returnValue = '';
  d.onclose = async () => {
    try {
      if (d.returnValue === 'copiar') await navigator.clipboard.writeText(c.v);
      if (d.returnValue === 'apagar' && confirm('Apagar esta mensagem para todos?')) {
        for (let i = 0; c?.t === 'midia' && i < c.n; i++) await deleteDoc(ref(g, 'partes', `${c.id}_${i}`));
        await updateDoc(ref(g, 'msgs', id), { apagada: true, iv: '', dados: '' });
      }
    } catch (err) { avisar(err); }
  };
  d.showModal();
}

// Imagens e vídeos são cifrados e divididos em partes (limite de 1 MB por documento).
const PARTE = 900000;
async function enviarMidia(g, arquivo) {
  let blob = arquivo;
  if (arquivo.type.startsWith('image/')) {
    const img = await createImageBitmap(arquivo);
    const k = Math.min(1, 1600 / Math.max(img.width, img.height));
    const tela = el('canvas', { width: img.width * k, height: img.height * k });
    tela.getContext('2d').drawImage(img, 0, 0, tela.width, tela.height);
    blob = await new Promise(ok => tela.toBlob(ok, 'image/jpeg', 0.75));
  } else if (!arquivo.type.startsWith('video/')) throw new Error('Escolha uma imagem ou um vídeo.');
  if (blob.size > 10e6) throw new Error('O vídeo deve ter no máximo 10 MB.');
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cifrado = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, g.chave, await blob.arrayBuffer()));
  const id = crypto.randomUUID(), n = Math.ceil(cifrado.length / PARTE);
  for (let i = 0; i < n; i++) await setDoc(ref(g, 'partes', `${id}_${i}`),
    { de: g.eu, hora: serverTimestamp(), b: Bytes.fromUint8Array(cifrado.slice(i * PARTE, (i + 1) * PARTE)) });
  await enviar(g, { t: 'midia', mime: blob.type, id, n, iv: b64(iv) });
}

async function midia(g, corpo, c) {
  const video = c.mime.startsWith('video/');
  if (!video && !c.mime.startsWith('image/')) return;
  const botao = el('button', { textContent: video ? '▶ Carregar vídeo' : 'Carregando imagem…' });
  corpo.append(botao);
  const abrirArquivo = async () => {
    botao.disabled = true;
    try {
      const partes = [];
      for (let i = 0; i < c.n; i++) partes.push((await getDoc(ref(g, 'partes', `${c.id}_${i}`))).data().b.toUint8Array());
      const claro = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(c.iv) }, g.chave, await new Blob(partes).arrayBuffer());
      const src = URL.createObjectURL(new Blob([claro], { type: c.mime }));
      botao.replaceWith(video ? el('video', { src, controls: true, playsInline: true }) : el('img', { src, alt: 'Imagem enviada' }));
    } catch { botao.disabled = false; botao.textContent = 'Falhou. Tocar para tentar de novo'; }
  };
  botao.onclick = abrirArquivo;
  if (!video) abrirArquivo();
}

// Só funciona depois que todos confirmam; as regras do Firestore conferem isso.
async function apagarSeAprovado(g) {
  const p = g.pedido;
  if (g.apagando || g.eu !== g.admin || !p || p.faltam.length) return;
  g.apagando = true;
  try {
    const antigas = c => getDocs(query(collection(db, 'grupos', g.id, c), where('hora', '<', p.quando)));
    const todas = [...(await antigas('msgs')).docs, ...(await antigas('partes')).docs];
    for (let i = 0; i < todas.length; i += 100) {
      const lote = writeBatch(db);
      todas.slice(i, i + 100).forEach(d => lote.delete(d.ref));
      await lote.commit();
    }
    await updateDoc(ref(g), { pedido: null });
  } finally { g.apagando = false; }
}

function texto(caixa, t) {
  const previas = [];
  for (const parte of t.split(/(https?:\/\/\S+)/)) {
    if (!/^https?:\/\//.test(parte)) { caixa.append(parte); continue; }
    caixa.append(el('a', { href: parte, textContent: parte, target: '_blank', rel: 'noopener noreferrer' }));
    const yt = parte.match(/^https?:\/\/(?:www\.|m\.)?(?:youtu\.be\/|youtube\.com\/(?:watch\?(?:\S*&)?v=|shorts\/|live\/))([\w-]{11})/);
    const ig = parte.match(/^https?:\/\/(?:www\.)?instagram\.com\/(?:[\w.]+\/)?(p|reels?|tv)\/([\w-]+)/);
    if (!yt && !ig) continue;
    previas.push(el('iframe', {
      src: yt ? 'https://www.youtube-nocookie.com/embed/' + yt[1]
        : `https://www.instagram.com/${ig[1] === 'reels' ? 'reel' : ig[1]}/${ig[2]}/embed`,
      className: ig ? 'insta' : '', loading: 'lazy', allowFullscreen: true,
      referrerPolicy: 'strict-origin-when-cross-origin', title: 'Prévia do vídeo'
    }));
  }
  caixa.append(...previas);
}

async function enviar(g, conteudo) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const dados = b64(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, g.chave, enc.encode(JSON.stringify(conteudo))));
  if (dados.length >= 1000000) throw new Error('Mensagem grande demais.');
  addDoc(msgs(g), { de: g.eu, hora: serverTimestamp(), iv: b64(iv), dados }).catch(avisar);
  g.tela.scrollTop = g.tela.scrollHeight;
}

function cabecalho() {
  const g = atual, p = g.pedido;
  $('#titulo').textContent = g.grupo;
  avatar($('#fotoGrupo'), g.foto, g.grupo).hidden = false;
  $('#convidar').hidden = g.eu !== g.admin;
  $('#entrar').hidden = !g.pedidos.length;
  if (g.pedidos.length) $('#entrar span').textContent = g.pedidos[0].data().nome + ' quer entrar no grupo.';
  $('#membros').textContent = Object.values(g.membros).join(', ');
  $('#apagar').hidden = g.eu !== g.admin || !!p;
  $('footer').hidden = false;
  $('#aviso').hidden = !p;
  if (!p) return;
  const falta = p.faltam.includes(g.eu);
  $('#aviso span').textContent = falta ? 'O administrador quer apagar todas as mensagens. Você concorda?'
    : 'Aguardando confirmação de: ' + p.faltam.map(m => g.membros[m]).join(', ');
  $('#sim').hidden = !falta;
  $('#nao').hidden = !falta && g.eu !== g.admin;
  $('#nao').textContent = g.eu === g.admin ? 'Cancelar' : 'Recusar';
}

function lista() {
  $('#lista').replaceChildren(...salvos.map(nome => {
    const id = nome.toLowerCase();
    const b = el('button', { textContent: (abertos.has(id) ? '' : '🔒 ') + nome,
      className: atual && atual.grupo.toLowerCase() === id ? 'ativo' : '',
      onclick: async () => {
        if (abertos.has(id)) return abrir(abertos.get(id));
        if (!chavesSalvas[id]) return pedirSenha(nome);
        try { await entrarNoGrupo(nome, localStorage.turmaNome, await abrirChaves(unb64(chavesSalvas[id])), 'entrar'); } catch (err) { avisar(err); }
      } });
    b.prepend(avatar(el('span', { className: 'av' }), fotosGrupos[id], nome));
    const li = el('li'); li.append(b); return li;
  }));
}

function abrir(g) {
  atual = g;
  $('#chat').replaceChildren(g.tela);
  document.body.classList.add('aberto');
  if (matchMedia(CELULAR).matches && !history.state) history.pushState({ chat: 1 }, '');
  cabecalho(); lista();
  g.tela.scrollTop = g.tela.scrollHeight;
}

function pedirSenha(grupo = '') {
  const f = $('#entrada form');
  f.grupo.value = grupo; f.senha.value = ''; f.nome.value = localStorage.turmaNome || '';
  $('#erro').textContent = '';
  $('#entrada').showModal();
}

async function entrarNoGrupo(grupo, nome, chaves, acao, silencioso) {
  const g = { grupo, nome, id: encodeURIComponent(grupo.toLowerCase()), membros: {}, fotos: {}, pedidos: [], caixas: new Map(),
    tela: el('div', { className: 'conversa' }), ...chaves };
  await conectar(g, acao);
  if (abertos.has(grupo.toLowerCase())) return silencioso || abrir(abertos.get(grupo.toLowerCase()));
  ouvir(g);
  chavesSalvas[grupo.toLowerCase()] = chaves.bits;
  localStorage.turmaChaves = JSON.stringify(chavesSalvas);
  publicarFoto(g).catch(console.error);
  abertos.set(grupo.toLowerCase(), g);
  localStorage.turmaNome = nome;
  if (!salvos.some(x => x.toLowerCase() === grupo.toLowerCase())) salvos.push(grupo);
  localStorage.turmaGrupos = JSON.stringify(salvos);
  if (silencioso) lista(); else abrir(g);
}

$('#entrada form').onsubmit = async e => {
  const acao = e.submitter.value, f = e.target;
  if (acao !== 'entrar' && acao !== 'criar') return;
  e.preventDefault();
  try {
    if (!crypto.subtle) throw new Error('Abra por http://localhost ou por um endereço https.');
    $('#erro').textContent = 'Abrindo…';
    const grupo = f.grupo.value.trim();
    await entrarNoGrupo(grupo, f.nome.value.trim(), await derivar(grupo, f.senha.value), acao);
    $('#entrada').close();
  } catch (err) { $('#erro').textContent = err.message; }
};

const avisar = err => alert(err.message);
$('#anexar').onclick = () => $('#arquivo').click();
$('#arquivo').onchange = async e => {
  const arquivo = e.target.files[0], g = atual, b = $('#anexar');
  e.target.value = '';
  if (!arquivo) return;
  b.disabled = true; b.textContent = '⏳';
  try { await enviarMidia(g, arquivo); } catch (err) { avisar(err); }
  b.disabled = false; b.textContent = '📎';
};
$('#novo').onclick = () => pedirSenha();
const fechar = () => document.body.classList.remove('aberto');
$('#voltar').onclick = () => history.state ? history.back() : fechar();
onpopstate = fechar;
$('#enviar').onpointerdown = e => e.preventDefault(); // mantém o teclado aberto
// Ajusta a tela quando o teclado do celular aparece.
const vv = window.visualViewport;
const ajustar = () => {
  if (vv.scale > 1.01) return;
  const zoom = Number(getComputedStyle(document.body).zoom) || 1;
  document.body.style.height = vv.height / zoom + 'px';
  document.body.style.top = vv.offsetTop / zoom + 'px';
};
if (vv) { vv.onresize = vv.onscroll = ajustar; ajustar(); }
$('#enviar').onclick = async () => {
  const campo = $('#texto'), v = campo.value.trim();
  if (!v) return;
  campo.value = '';
  try { await enviar(atual, { t: 'texto', v }); } catch (err) { campo.value = v; avisar(err); }
};
$('#texto').onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey && !matchMedia('(pointer:coarse)').matches) { e.preventDefault(); $('#enviar').click(); } };
$('#apagar').onclick = () => confirm('Pedir aos membros para apagar TODAS as mensagens?') &&
  updateDoc(ref(atual), { pedido: { faltam: Object.keys(atual.membros).filter(m => m !== atual.eu), quando: serverTimestamp() } }).catch(avisar);
$('#sim').onclick = () => updateDoc(ref(atual), { 'pedido.faltam': arrayRemove(atual.eu) }).catch(avisar);
$('#nao').onclick = () => updateDoc(ref(atual), { pedido: null }).catch(avisar);

// Toque no microfone para começar e toque de novo para enviar (máximo de 90 segundos).
$('#voz').onclick = async () => {
  if (gravador) return gravador.stop();
  const destino = atual;
  try {
    const som = await navigator.mediaDevices.getUserMedia({ audio: true });
    const partes = [], rec = gravador = new MediaRecorder(som, { audioBitsPerSecond: 32000 });
    const limite = setTimeout(() => rec.state === 'recording' && rec.stop(), 90000);
    rec.ondataavailable = e => partes.push(e.data);
    rec.onstop = () => {
      clearTimeout(limite);
      som.getTracks().forEach(t => t.stop());
      gravador = null;
      $('#voz').classList.remove('gravando'); $('#voz').textContent = '🎤';
      const leitor = new FileReader();
      leitor.onload = () => enviar(destino, { t: 'audio', v: leitor.result }).catch(avisar);
      leitor.readAsDataURL(new Blob(partes, { type: rec.mimeType.split(';')[0] }));
    };
    rec.start();
    $('#voz').classList.add('gravando'); $('#voz').textContent = '⏹';
  } catch (err) {
    gravador = null;
    alert(err.name === 'NotAllowedError'
      ? 'Microfone bloqueado. Toque no ⓘ ao lado do endereço > Permissões > Microfone > Permitir. Se não aparecer, libere o microfone do Chrome nas configurações do Android.'
      : err.name === 'NotReadableError' ? 'Outro app está usando o microfone. Feche-o e tente de novo.'
      : 'Não foi possível gravar (' + err.name + ').');
  }
};

lista();

async function abrirChaves(bytes) {
  return { chave: await crypto.subtle.importKey('raw', bytes.slice(0, 32), 'AES-GCM', false, ['encrypt', 'decrypt']),
    auth: b64(bytes.slice(32)), bits: b64(bytes) };
}
async function cifrar(chave, texto) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  return b64(iv) + '.' + b64(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, chave, enc.encode(texto)));
}
async function decifrar(chave, s) {
  if (!s) return '';
  const [iv, dados] = s.split('.');
  return dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(iv) }, chave, unb64(dados)));
}

// Fotos de perfil
function avatar(alvo, url, nome) {
  const ok = url?.startsWith('data:image/jpeg;base64,');
  alvo.style.backgroundImage = ok ? `url("${url}")` : '';
  alvo.textContent = ok ? '' : (nome || '?')[0].toUpperCase();
  return alvo;
}
function pintarAutor(g, b) {
  const id = b.dataset.de;
  b.replaceChildren(avatar(el('span', { className: 'av' }), g.fotos[id], g.membros[id]), g.membros[id] || '');
}
function escolherFoto(usar) {
  const campo = el('input', { type: 'file', accept: 'image/*' });
  campo.onchange = async () => {
    try {
      const img = await createImageBitmap(campo.files[0]), l = Math.min(img.width, img.height);
      const tela = el('canvas', { width: 128, height: 128 });
      tela.getContext('2d').drawImage(img, (img.width - l) / 2, (img.height - l) / 2, l, l, 0, 0, 128, 128);
      await usar(tela.toDataURL('image/jpeg', 0.7));
    } catch (err) { avisar(err); }
  };
  campo.click();
}
async function publicarFoto(g) {
  if (localStorage.turmaFoto) await updateDoc(ref(g, 'membros', g.eu), { foto: await cifrar(g.chave, localStorage.turmaFoto) });
}
const minhaFoto = () => avatar($('#perfil'), localStorage.turmaFoto, localStorage.turmaNome || '👤');
$('#perfil').onclick = () => escolherFoto(async url => {
  localStorage.turmaFoto = url; minhaFoto();
  for (const g of abertos.values()) await publicarFoto(g);
});
$('#fotoGrupo').onclick = () => {
  const g = atual;
  if (g && g.eu === g.admin) escolherFoto(async url => updateDoc(ref(g), { foto: await cifrar(g.chave, url) }));
};

// Modo escuro
const tema = t => {
  document.documentElement.dataset.tema = localStorage.turmaTema = t;
  $('#tema').textContent = t === 'escuro' ? '☀️' : '🌙';
};
tema(localStorage.turmaTema || (matchMedia('(prefers-color-scheme: dark)').matches ? 'escuro' : 'claro'));
$('#tema').onclick = () => tema(localStorage.turmaTema === 'escuro' ? 'claro' : 'escuro');
minhaFoto();

// Convites: a chave do grupo viaja cifrada (ECDH) e só depois que o dono aceita.
const par = () => crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveKey']);
const exportar = async k => JSON.stringify(await crypto.subtle.exportKey('jwk', k));
const comum = async (priv, pub) => crypto.subtle.deriveKey({ name: 'ECDH',
  public: await crypto.subtle.importKey('jwk', JSON.parse(pub), { name: 'ECDH', namedCurve: 'P-256' }, false, []) },
  priv, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);

$('#convidar').onclick = async () => {
  const g = atual, aviso = $('#conviteAviso'), campo = $('#conviteCodigo'), copiar = $('#conviteCopiar');
  campo.textContent = '';
  copiar.hidden = true;
  aviso.textContent = 'Gerando código…';
  $('#convite').showModal();
  const demora = setTimeout(() => aviso.textContent = 'O Firebase não respondeu. Verifique sua internet.', 10000);
  const codigo = [...crypto.getRandomValues(new Uint8Array(8))].map(n => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[n % 32]).join('');
  try {
    await setDoc(doc(db, 'convites', codigo), { grupo: g.id, admin: g.eu, expira: new Date(Date.now() + 600000), nome: g.grupo });
    g.parar?.();
    g.parar = onSnapshot(collection(db, 'convites', codigo, 'pedidos'), snap => {
      g.pedidos = snap.docs.filter(d => !d.data().dados && !d.data().recusado);
      if (g.pedidos.length) $('#convite').close(); // mostra o pedido para aceitar
      if (g === atual) cabecalho();
    }, console.error);
    campo.textContent = codigo;
    copiar.hidden = false;
    copiar.textContent = 'Copiar';
    copiar.onclick = () => navigator.clipboard.writeText(codigo).then(() => copiar.textContent = 'Copiado',
      () => copiar.textContent = 'Toque e segure no código');
    aviso.textContent = 'Vale por 10 minutos. Deixe o app aberto para aceitar o pedido.';
  } catch (err) {
    aviso.textContent = err.code === 'permission-denied'
      ? 'O Firebase recusou. Publique o firestore.rules mais recente em Firestore Database > Regras.'
      : 'Não foi possível gerar o código: ' + err.message;
  } finally { clearTimeout(demora); }
};
async function responder(aceitar) {
  const g = atual, p = g.pedidos[0];
  try {
    if (!aceitar) return await updateDoc(p.ref, { recusado: true });
    const meu = await par();
    const [iv, dados] = (await cifrar(await comum(meu.privateKey, p.data().pub), g.bits)).split('.');
    await updateDoc(p.ref, { pub2: await exportar(meu.publicKey), iv, dados });
  } catch (err) { avisar(err); }
}
$('#aceitar').onclick = () => responder(true);
$('#negar').onclick = () => responder(false);

$('#comCodigo').onclick = () => {
  $('#entrada').close();
  $('#codigo').reset();
  $('#codigo').nome.value = localStorage.turmaNome || '';
  $('#estado').textContent = '';
  $('#porCodigo').showModal();
};
$('#codigo').onsubmit = async e => {
  if (e.submitter.value !== 'pedir') return;
  e.preventDefault();
  const f = e.target, codigo = f.codigo.value.trim().toUpperCase(), nome = f.nome.value.trim();
  try {
    await auth.authStateReady();
    const eu = (auth.currentUser || (await signInAnonymously(auth)).user).uid;
    const convite = await getDoc(doc(db, 'convites', codigo)).catch(() => null);
    if (!convite?.exists()) throw new Error('Código inválido ou vencido.');
    const meu = await par(), pedido = doc(db, 'convites', codigo, 'pedidos', eu);
    await deleteDoc(pedido);
    await setDoc(pedido, { nome, pub: await exportar(meu.publicKey) });
    $('#estado').textContent = 'Pedido enviado. Aguarde o dono do grupo aceitar, sem fechar esta janela.';
    const parar = onSnapshot(pedido, async s => {
      const r = s.data();
      if (!r || (!r.dados && !r.recusado)) return;
      parar();
      if (r.recusado) return void ($('#estado').textContent = 'O pedido foi recusado.');
      try {
        const bits = await decifrar(await comum(meu.privateKey, r.pub2), r.iv + '.' + r.dados);
        await entrarNoGrupo(convite.data().nome, nome, await abrirChaves(unb64(bits)), 'entrar');
        chavesSalvas[convite.data().nome.toLowerCase()] = bits;
        localStorage.turmaChaves = JSON.stringify(chavesSalvas);
        $('#porCodigo').close();
      } catch (err) { $('#estado').textContent = err.message; }
    });
    $('#porCodigo').addEventListener('close', () => parar(), { once: true });
  } catch (err) { $('#estado').textContent = err.message; }
};

// Notificações (funcionam com o site aberto ou em segundo plano)
navigator.serviceWorker?.register('sw.js').catch(console.error);
async function notificar(g, m) {
  if (window.Notification?.permission !== 'granted' || (!document.hidden && atual === g)) return;
  const sw = await navigator.serviceWorker.ready;
  await sw.showNotification(g.grupo, { body: 'Nova mensagem de ' + (g.membros[m.de] || 'um membro'), tag: g.id, renotify: true });
}
const sino = () => $('#avisos').hidden = window.Notification?.permission === 'granted';
$('#avisos').onclick = async () => {
  if (!window.Notification) return alert('Este navegador não permite notificações.');
  if (await Notification.requestPermission() !== 'granted') alert('Notificações bloqueadas. Libere no ⓘ ao lado do endereço > Permissões > Notificações.');
  sino();
};
sino();

for (const nome of salvos) {
  const bits = chavesSalvas[nome.toLowerCase()];
  if (bits) abrirChaves(unb64(bits)).then(c => entrarNoGrupo(nome, localStorage.turmaNome, c, 'entrar', true)).catch(console.error);
}
