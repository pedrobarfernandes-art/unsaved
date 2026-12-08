import React, { useState, useEffect, useRef } from 'react';
import { joinRoom } from 'trystero/nostr';

const DEFAULT_ROOMS = {
  geral: {
    slug: 'geral',
    name: '#geral',
    description: 'Edição principal. Use > para citar ou /dado, /moeda, /8ball para jogar.',
    topics: [
      {
        id: 'welcome-1',
        title: 'MANUAL DO UNSAVED: COMANDOS DE JOGO E REGRAS',
        author: 'redacao',
        time: 'Hoje',
        content:
          '> Bem-vindo ao arquivo vivo.\n> Tudo que não for salvo será perdido quando o último dispositivo sair.\n\nExperimente responder usando comandos:\n- /dado 20 (rola um dado de 20 lados)\n- /moeda (cara ou coroa)\n- /8ball Sua pergunta aqui? (consulta o oráculo)\n- /escolher café, chá, água (sorteia uma opção)',
        replies: [
          {
            id: 'r1',
            author: 'leitor_01',
            time: 'Agora',
            content: '> Testando o greentext clássico.\n[DADO d20]: 18'
          }
        ]
      }
    ]
  }
};

function getDeviceId() {
  let id = localStorage.getItem('unsaved_device_id');
  if (!id) {
    id = 'dev-' + Math.random().toString(36).substring(2, 10);
    localStorage.setItem('unsaved_device_id', id);
  }
  return id;
}

function parseGameCommands(rawText) {
  return rawText
    .split('\n')
    .map((line) => {
      const trimmed = line.trim();
      if (trimmed.startsWith('/dado')) {
        const sides = parseInt(trimmed.split(' ')[1], 10) || 6;
        const max = Math.min(Math.max(sides, 2), 1000);
        const roll = Math.floor(Math.random() * max) + 1;
        return `[DADO d${max}]: ${roll}`;
      }
      if (trimmed === '/moeda') {
        return `[MOEDA]: ${Math.random() < 0.5 ? 'CARA' : 'COROA'}`;
      }
      if (trimmed.startsWith('/8ball')) {
        const question = trimmed.replace('/8ball', '').trim();
        const answers = [
          'Com certeza.',
          'Os sinais apontam que sim.',
          'Sem dúvida alguma.',
          'Melhor não te dizer agora.',
          'Concentre-se e pergunte novamente.',
          'Não conte com isso.',
          'Minhas fontes dizem que não.',
          'Perspectiva duvidosa.'
        ];
        const pick = answers[Math.floor(Math.random() * answers.length)];
        return `${question ? `Pergunta: "${question}"\n` : ''}[ORÁCULO]: ${pick}`;
      }
      if (trimmed.startsWith('/escolher')) {
        const items = trimmed
          .replace('/escolher', '')
          .split(',')
          .map((i) => i.trim())
          .filter(Boolean);
        if (items.length > 1) {
          const chosen = items[Math.floor(Math.random() * items.length)];
          return `[ESCOLHA ENTRE (${items.join(' / ')})]: ${chosen}`;
        }
      }
      return line;
    })
    .join('\n');
}
export default function App() {
  const [nick, setNick] = useState(() => localStorage.getItem('unsaved_nick') || 'anonimo');
  const [slug, setSlug] = useState(() => {
    const h = window.location.hash;
    return h.startsWith('#/sala/') ? h.replace('#/sala/', '') : '';
  });

  const [rooms, setRooms] = useState(() => {
    try {
      const saved = sessionStorage.getItem('unsaved_rooms');
      return saved ? JSON.parse(saved) : DEFAULT_ROOMS;
    } catch {
      return DEFAULT_ROOMS;
    }
  });

  const [deviceCount, setDeviceCount] = useState(1);
  const [copied, setCopied] = useState(false);
  const [roomName, setRoomName] = useState('');
  const [roomDesc, setRoomDesc] = useState('');
  const [topicId, setTopicId] = useState(null);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [reply, setReply] = useState('');
  const [showForm, setShowForm] = useState(false);

  const fileRef = useRef(null);
  const syncRef = useRef(null);
  const myDeviceId = useRef(getDeviceId());

  useEffect(() => {
    localStorage.setItem('unsaved_nick', nick);
  }, [nick]);

  useEffect(() => {
    sessionStorage.setItem('unsaved_rooms', JSON.stringify(rooms));
  }, [rooms]);

  useEffect(() => {
    const onHash = () => {
      const h = window.location.hash;
      setSlug(h.startsWith('#/sala/') ? h.replace('#/sala/', '') : '');
      setTopicId(null);
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  useEffect(() => {
    if (!slug) {
      setDeviceCount(1);
      return;
    }

    const activeDevices = new Set([myDeviceId.current]);
    const refreshDevices = () => setDeviceCount(activeDevices.size);

    const mergeRoomData = (localRoom, remoteRoom) => {
      if (!remoteRoom) return localRoom;
      if (!localRoom) return remoteRoom;

      const topicMap = new Map();
      [...(localRoom.topics || []), ...(remoteRoom.topics || [])].forEach((t) => {
        if (!topicMap.has(t.id)) {
          topicMap.set(t.id, t);
        } else {
          const existing = topicMap.get(t.id);
          const replyMap = new Map();
          [...(existing.replies || []), ...(t.replies || [])].forEach((r) => {
            replyMap.set(r.id, r);
          });
          topicMap.set(t.id, {
            ...existing,
            replies: Array.from(replyMap.values())
          });
        }
      });

      return {
        ...localRoom,
        name: remoteRoom.name || localRoom.name,
        description: remoteRoom.description || localRoom.description,
        topics: Array.from(topicMap.values())
      };
    };

    const bc = new BroadcastChannel(`unsaved_${slug}`);
    bc.postMessage({ type: 'SYNC_REQ' });

    bc.onmessage = (e) => {
      if (e.data.type === 'SYNC_REQ') {
        setRooms((cur) => {
          bc.postMessage({ type: 'SYNC', data: cur[slug] });
          return cur;
        });
      } else if (e.data.type === 'SYNC' && e.data.data) {
        setRooms((prev) => ({
          ...prev,
          [slug]: mergeRoomData(prev[slug], e.data.data)
        }));
      }
    };

    let p2pRoom = null;
    try {
      p2pRoom = joinRoom(
        {
          appId: 'unsaved-nostr-br-v3',
          rtcConfig: {
            iceServers: [
              { urls: 'stun:https://google.com' },
              { urls: 'stun:https://google.com' },
              { urls: 'stun:https://cloudflare.com' }
            ]
          }
        },
        `room-${slug}`
      );

      const [sendSync, getSync] = p2pRoom.makeAction('sync');
      const [sendDevice, getDevice] = p2pRoom.makeAction('device');

      syncRef.current = (updatedRoom) => {
        bc.postMessage({ type: 'SYNC', data: updatedRoom });
        try {
          sendSync(updatedRoom);
        } catch {}
      };

      getSync((incomingRoom) => {
        if (incomingRoom && incomingRoom.slug === slug) {
          setRooms((prev) => ({
            ...prev,
            [slug]: mergeRoomData(prev[slug], incomingRoom)
          }));
        }
      });

      getDevice((payload) => {
        if (payload?.deviceId) {
          activeDevices.add(payload.deviceId);
          refreshDevices();
        }
      });

      p2pRoom.onPeerJoin((peerId) => {
        try {
          sendDevice({ deviceId: myDeviceId.current }, peerId);
        } catch {}
        setRooms((cur) => {
          if (cur[slug]) {
            try {
              sendSync(cur[slug], peerId);
            } catch {}
          }
          return cur;
        });
      });

      p2pRoom.onPeerLeave(() => {
        activeDevices.clear();
        activeDevices.add(myDeviceId.current);
        refreshDevices();
        try {
          sendDevice({ deviceId: myDeviceId.current });
        } catch {}
      });
    } catch (err) {
      console.warn('Erro Nostr WebRTC:', err);
      syncRef.current = (updatedRoom) => bc.postMessage({ type: 'SYNC', data: updatedRoom });
    }

    return () => {
      bc.close();
      if (p2pRoom) {
        try {
          p2pRoom.leave();
        } catch {}
      }
    };
  }, [slug]);


      const [sendSync, getSync] = p2pRoom.makeAction('sync');
      const [sendDevice, getDevice] = p2pRoom.makeAction('device');

      syncRef.current = (updatedRoom) => {
        bc.postMessage({ type: 'SYNC', data: updatedRoom });
        try {
          sendSync(updatedRoom);
        } catch (err) {
          console.warn('Erro ao enviar sync P2P:', err);
        }
      };

      getSync((incomingRoom) => {
        if (incomingRoom && incomingRoom.slug === slug) {
          setRooms((prev) => ({ ...prev, [slug]: incomingRoom }));
        }
      });

      getDevice((payload) => {
        if (payload?.deviceId) {
          activeDevices.add(payload.deviceId);
          refreshDevices();
        }
      });

      p2pRoom.onPeerJoin((peerId) => {
        try {
          sendDevice({ deviceId: myDeviceId.current }, peerId);
        } catch {}
        setRooms((cur) => {
          if (cur[slug]) {
            try {
              sendSync(cur[slug], peerId);
            } catch {}
          }
          return cur;
        });
      });

      p2pRoom.onPeerLeave(() => {
        activeDevices.clear();
        activeDevices.add(myDeviceId.current);
        refreshDevices();
        try {
          sendDevice({ deviceId: myDeviceId.current });
        } catch {}
      });
    } catch (err) {
      console.warn('Falha ao iniciar WebRTC:', err);
      syncRef.current = (updatedRoom) => bc.postMessage({ type: 'SYNC', data: updatedRoom });
    }

    return () => {
      bc.close();
      if (p2pRoom) {
        try {
          p2pRoom.leave();
        } catch {}
      }
    };
  }, [slug]);

  const openRoom = (s) => {
    if (!s) return;
    window.location.hash = `#/sala/${s}`;
    setSlug(s);
    setTopicId(null);
  };

  const goHome = () => {
    window.location.hash = '';
    setSlug('');
    setTopicId(null);
  };

  const createRoom = (e) => {
    e.preventDefault();
    const raw = roomName.trim();
    if (!raw) return;
    const s =
      raw
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/(^-|-$)+/g, '') || `sala-${Date.now()}`;

    const created = {
      slug: s,
      name: raw.startsWith('#') ? raw : `#${raw}`,
      description: roomDesc.trim() || 'Edição local efêmera.',
      topics: []
    };
    setRooms((prev) => ({ ...prev, [s]: created }));
    setRoomName('');
    setRoomDesc('');
    openRoom(s);
  };

  const createTopic = (e) => {
    e.preventDefault();
    if (!title.trim() || !body.trim()) return;
    const processedBody = parseGameCommands(body.trim());
    const newT = {
      id: `t-${Date.now()}`,
      title: title.trim(),
      author: nick || 'anonimo',
      time: new Date().toLocaleTimeString(),
      content: processedBody,
      replies: []
    };
    setRooms((prev) => {
      const cur = prev[slug] || { slug, name: `#${slug}`, description: 'Sala local', topics: [] };
      const updated = { ...cur, topics: [newT, ...cur.topics] };
      if (syncRef.current) syncRef.current(updated);
      return { ...prev, [slug]: updated };
    });
    setTitle('');
    setBody('');
    setShowForm(false);
  };

  const sendReply = (e) => {
    e.preventDefault();
    if (!reply.trim()) return;
    const processedReply = parseGameCommands(reply.trim());
    const newR = {
      id: `r-${Date.now()}`,
      author: nick || 'anonimo',
      time: new Date().toLocaleTimeString(),
      content: processedReply
    };
    setRooms((prev) => {
      const cur = prev[slug];
      const updated = {
        ...cur,
        topics: cur.topics.map((t) =>
          t.id === topicId ? { ...t, replies: [...t.replies, newR] } : t
        )
      };
      if (syncRef.current) syncRef.current(updated);
      return { ...prev, [slug]: updated };
    });
    setReply('');
  };

  const saveState = () => {
    if (!rooms[slug]) return;
    const blob = new Blob([JSON.stringify(rooms[slug], null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `unsaved-${slug}.json`;
    a.click();
  };

  const loadState = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      try {
        const parsed = JSON.parse(ev.target.result);
        if (parsed?.slug && Array.isArray(parsed.topics)) {
          setRooms((prev) => ({ ...prev, [parsed.slug]: parsed }));
          openRoom(parsed.slug);
        } else {
          alert('Arquivo Save State inválido.');
        }
      } catch {
        alert('Erro ao ler o JSON.');
      }
    };
    reader.readAsText(file);
  };

  const copyLink = () => {
    navigator.clipboard.writeText(window.location.href);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const renderFormattedText = (text) => {
    return text.split('\n').map((line, idx) => {
      const isQuote = line.trim().startsWith('>');
      return (
        <div
          key={idx}
          style={{
            color: isQuote ? '#2E6F40' : 'inherit',
            fontStyle: isQuote ? 'italic' : 'normal'
          }}
        >
          {line || '\u00A0'}
        </div>
      );
    });
  };

  const activeRoom = slug
    ? rooms[slug] || { slug, name: `#${slug}`, description: 'Sala local', topics: [] }
    : null;
  const activeTopic = activeRoom?.topics.find((t) => t.id === topicId);
  return (
    <div className="app-container theme-paper">

      <header className="header">
        <div>
          <span className="brand-title" style={{ cursor: 'pointer' }} onClick={goHome}>
            [UNSAVED]
          </span>{' '}
          <span className="subtitle"> Tudo o que não for salvo será perdido.</span>
        </div>
        <div className="controls">
          <input
            className="input input-small"
            value={nick}
            onChange={(e) => setNick(e.target.value)}
            placeholder="apelido"
          />
        </div>
      </header>

      <main className="main-wrapper">
        <div
          className="box"
          style={{
            padding: '8px 12px',
            textAlign: 'center',
            fontSize: '0.72rem',
            fontFamily: 'Courier New, monospace',
            opacity: 0.75,
            borderStyle: 'dashed'
          }}
        >
          [CLASSIFICADOS / ESPAÇO PUBLICITÁRIO ADSENSE — APOIE A EDIÇÃO GRATUITA]
        </div>

        {!slug ? (
          <>
            <section className="box">
              <div className="accent-title">&gt; MANIFESTO EDITORIAL &amp; REGRAS</div>
              <p style={{ fontSize: '0.92rem' }}>
                Não existem servidores centrais arquivando suas palavras. Cada sala vive apenas na
                memória dos dispositivos conectados a ela. Se o último leitor sair sem baixar um{' '}
                <strong>Save State (.json)</strong>, o histórico evapora. (Conexão direta P2P via
                WebRTC: seu IP fica visível apenas aos dispositivos na mesma sala).
              </p>
            </section>

            <div className="grid-2">
              <form className="box" onSubmit={createRoom}>
                <div className="accent-title">+ ABRIR NOVA SALA LOCAL</div>
                <input
                  className="input"
                  required
                  placeholder="Nome da sala (ex: rpg, cinema, debates)"
                  value={roomName}
                  onChange={(e) => setRoomName(e.target.value)}
                />
                <input
                  className="input"
                  placeholder="Linha editorial / descrição curta"
                  value={roomDesc}
                  onChange={(e) => setRoomDesc(e.target.value)}
                />
                <button type="submit" className="btn btn-primary" style={{ width: '100%' }}>
                  [PUBLICAR SALA AGORA]
                </button>
              </form>

              <div
                className="box"
                style={{ display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}
              >
                <div>
                  <div className="accent-title">^ RESTAURAR SAVE STATE (.JSON)</div>
                  <p className="subtitle" style={{ marginBottom: '12px' }}>
                    Carregue um arquivo de edição salva no seu PC para reabrir um fórum encerrado.
                  </p>
                </div>
                <input
                  ref={fileRef}
                  type="file"
                  accept=".json"
                  onChange={loadState}
                  style={{ display: 'none' }}
                />
                <button
                  type="button"
                  className="btn"
                  style={{ width: '100%' }}
                  onClick={() => fileRef.current?.click()}
                >
                  [CARREGAR ARQUIVO .JSON]
                </button>
              </div>
            </div>

            <section>
              <div className="accent-title">● SALAS ATIVAS NESTA SESSÃO</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                {Object.values(rooms).map((r) => (
                  <div
                    key={r.slug}
                    className="box box-clickable"
                    onClick={() => openRoom(r.slug)}
                    style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}
                  >
                    <div>
                      <strong>{r.name}</strong>
                      <div className="subtitle">{r.description}</div>
                    </div>
                    <span className="accent-title" style={{ margin: 0, border: 'none' }}>
                      {r.topics.length} tópico(s) &rarr;
                    </span>
                  </div>
                ))}
              </div>
            </section>
          </>
        ) : (
          <>
            <div className={`status-bar ${deviceCount === 1 ? 'status-danger' : 'status-safe'}`}>
              <span>
                {deviceCount === 1
                  ? '[⚠ 1 DISPOSITIVO ATIVO — SE VOCÊ SAIR SEM SALVAR, TUDO SERÁ PERDIDO]'
                  : `[● ${deviceCount} DISPOSITIVOS ÚNICOS SEGURANDO ESTA SALA]`}
              </span>
              <button type="button" className="btn btn-primary" onClick={saveState}>
                [CRIAR SAVE STATE .JSON]
              </button>
            </div>

            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: '10px'
              }}
            >
              <div>
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={goHome}
                  style={{ marginBottom: '8px' }}
                >
                  &larr; VOLTAR AO ÍNDICE
                </button>
                <h2>{activeRoom.name}</h2>
                <p className="subtitle">{activeRoom.description}</p>
              </div>
              <button type="button" className="btn btn-ghost" onClick={copyLink}>
                {copied ? '[LINK COPIADO!]' : '[COPIAR LINK DA SALA]'}
              </button>
            </div>

            {activeTopic ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                <button
                  type="button"
                  className="btn btn-ghost"
                  style={{ alignSelf: 'flex-start' }}
                  onClick={() => setTopicId(null)}
                >
                  &larr; VOLTAR AOS TÓPICOS
                </button>

                <article className="box">
                  <div className="topic-meta">
                    <span>
                      Por: <strong>{activeTopic.author}</strong>
                    </span>
                    <span>
                      No. {activeTopic.id.slice(-4)} • {activeTopic.time}
                    </span>
                  </div>
                  <h3>{activeTopic.title}</h3>
                  <div className="pre-text">{renderFormattedText(activeTopic.content)}</div>
                </article>

                <div className="accent-title">Respostas ({activeTopic.replies.length})</div>

                {activeTopic.replies.map((rep) => (
                  <div key={rep.id} className="box" style={{ padding: '12px' }}>
                    <div className="topic-meta">
                      <span>
                        <strong>{rep.author}</strong>
                      </span>
                      <span>
                        No. {rep.id.slice(-4)} • {rep.time}
                      </span>
                    </div>
                    <div className="pre-text">{renderFormattedText(rep.content)}</div>
                  </div>
                ))}

                <form onSubmit={sendReply} className="box">
                  <div className="subtitle" style={{ marginBottom: '6px' }}>
                    Dica: use <code>&gt;</code> para citar ou comandos <code>/dado 20</code>,{' '}
                    <code>/moeda</code>, <code>/8ball</code>, <code>/escolher a, b</code>
                  </div>
                  <textarea
                    className="textarea"
                    rows={3}
                    required
                    placeholder="Escreva sua resposta ou comando..."
                    value={reply}
                    onChange={(e) => setReply(e.target.value)}
                  />
                  <button type="submit" className="btn btn-primary">
                    [PUBLICAR RESPOSTA]
                  </button>
                </form>
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                <div
                  style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}
                >
                  <span className="accent-title" style={{ margin: 0, border: 'none' }}>
                    Tópicos ({activeRoom.topics.length})
                  </span>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => setShowForm(!showForm)}
                  >
                    {showForm ? '[CANCELAR]' : '[+ NOVO TÓPICO]'}
                  </button>
                </div>

                {showForm && (
                  <form onSubmit={createTopic} className="box">
                    <input
                      className="input"
                      required
                      placeholder="Manchete / Título do tópico..."
                      value={title}
                      onChange={(e) => setTitle(e.target.value)}
                    />
                    <textarea
                      className="textarea"
                      rows={4}
                      required
                      placeholder="Texto do tópico (suporta >greentext e comandos /dado, /moeda, /8ball)..."
                      value={body}
                      onChange={(e) => setBody(e.target.value)}
                    />
                    <button type="submit" className="btn btn-primary">
                      [PUBLICAR TÓPICO]
                    </button>
                  </form>
                )}

                {activeRoom.topics.map((t) => (
                  <div
                    key={t.id}
                    className="box box-clickable"
                    onClick={() => setTopicId(t.id)}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <strong>{t.title}</strong>
                      <span className="subtitle">{t.replies.length} resp.</span>
                    </div>
                    <div className="topic-meta" style={{ margin: 0, marginTop: '6px', border: 'none' }}>
                      <span>[{t.author}]</span>
                      <span>
                        No. {t.id.slice(-4)} • {t.time}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </main>
    </div>
  );
}
