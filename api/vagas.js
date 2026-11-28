import { timingSafeEqual } from 'node:crypto';

// Origens autorizadas a chamar esta API a partir de um navegador
const ORIGENS_PERMITIDAS = [
  'https://imperiotrivial.com',
  'https://www.imperiotrivial.com',
  'https://financeiro.imperiotrivial.com'
];

// Limites (o Notion aceita no máximo 2000 caracteres por bloco de texto)
const LIMITES = { titulo: 150, setor: 200, tipo: 200, local: 500, descricao: 2000, requisitos: 2000, beneficios: 2000 };

function chaveValida(req) {
  const esperada = process.env.ADMIN_API_KEY || '';
  if (!esperada) return null; // não configurada -> bloquear escrita
  const auth = String(req.headers.authorization || '');
  const recebida = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  const a = Buffer.from(recebida);
  const b = Buffer.from(esperada);
  return a.length === b.length && timingSafeEqual(a, b);
}

function textoSeguro(valor, max) {
  if (valor == null || valor === '') return '';
  if (typeof valor !== 'string') return null;
  return valor.length > max ? null : valor;
}

export default async function handler(req, res) {
  // CORS: só as origens autorizadas (nunca '*')
  const origin = req.headers.origin || '';
  res.setHeader('Vary', 'Origin');
  if (ORIGENS_PERMITIDAS.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  if (req.method === 'OPTIONS') return res.status(204).end();

  // Escrita (POST/PATCH) exige chave de administração
  if (req.method === 'POST' || req.method === 'PATCH') {
    const ok = chaveValida(req);
    if (ok === null) {
      return res.status(503).json({ ok: false, error: 'Escrita desativada: falta configurar ADMIN_API_KEY.' });
    }
    if (!ok) {
      return res.status(401).json({ ok: false, error: 'Não autorizado.' });
    }
  }

  const NOTION_TOKEN = process.env.NOTION_TOKEN;
  // Limpa possíveis caracteres extras caso tenhas colado o URL inteiro do Notion em vez de só os 32 caracteres
  const rawDb = (process.env.NOTION_VAGAS_ID || '').trim();
  const matchId = rawDb.match(/[a-f0-9]{32}/i);
  const VAGAS_DB = matchId ? matchId[0] : rawDb;

  if (!NOTION_TOKEN || !VAGAS_DB) {
    console.error('Falta NOTION_TOKEN ou NOTION_VAGAS_ID');
    return res.status(500).json({ ok: false, error: 'Serviço não configurado.' });
  }

  const headers = {
    'Authorization': `Bearer ${NOTION_TOKEN}`,
    'Notion-Version': '2022-06-28',
    'Content-Type': 'application/json'
  };

  // Função auxiliar que ignora acentos e maiúsculas para encontrar a coluna certa
  const norm = (str) => String(str || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

  try {
    // 1. GET: Lista as vagas (público)
    if (req.method === 'GET') {
      const response = await fetch(`https://api.notion.com/v1/databases/${VAGAS_DB}/query`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          sorts: [{ timestamp: 'created_time', direction: 'descending' }]
        })
      });

      const data = await response.json();
      if (!response.ok) {
        console.error('Notion GET falhou:', data.code || response.status, data.message);
        return res.status(502).json({ ok: false, error: 'Não foi possível carregar as vagas.' });
      }

      const vagas = (data.results || []).map(page => {
        const props = page.properties || {};
        let titulo = '', setor = '', tipo = '', local = '', descricao = '', requisitos = '', beneficios = '', ativa = true;

        for (const [nomeCol, prop] of Object.entries(props)) {
          const k = norm(nomeCol);
          let txt = '';
          if (prop.type === 'title') txt = prop.title.map(t => t.plain_text).join('');
          else if (prop.type === 'rich_text') txt = prop.rich_text.map(t => t.plain_text).join('');
          else if (prop.type === 'select' && prop.select) txt = prop.select.name;

          if (prop.type === 'title' || k.includes('titul') || k.includes('vaga') || k.includes('nome')) titulo = txt || titulo;
          else if (k.includes('setor') || k.includes('area')) setor = txt;
          else if (k.includes('tipo') || k.includes('regime') || k.includes('contrato')) tipo = txt;
          else if (k.includes('local') || k.includes('zona') || k.includes('cidade')) local = txt;
          else if (k.includes('descr') || k.includes('funcao')) descricao = txt;
          else if (k.includes('requi') || k.includes('perfil')) requisitos = txt;
          else if (k.includes('benef') || k.includes('oferec')) beneficios = txt;
          else if (prop.type === 'checkbox' && (k.includes('ativ') || k.includes('visiv') || k.includes('pub'))) ativa = prop.checkbox;
        }

        return {
          id: page.id,
          titulo,
          setor,
          tipo,
          local,
          descricao,
          requisitos: requisitos.split('\n').filter(Boolean),
          beneficios: beneficios.split('\n').filter(Boolean),
          ativa
        };
      });

      res.setHeader('Cache-Control', 'public, s-maxage=60, stale-while-revalidate=300');
      return res.status(200).json({ ok: true, vagas });
    }

    // 2. POST: Descobre primeiro os nomes exatos das colunas da tabela no Notion e grava
    if (req.method === 'POST') {
      const body = req.body || {};
      const campos = {};
      for (const [campo, max] of Object.entries(LIMITES)) {
        const v = textoSeguro(body[campo], max);
        if (v === null) {
          return res.status(400).json({ ok: false, error: `Campo "${campo}" inválido ou demasiado longo (máx. ${max}).` });
        }
        campos[campo] = v.trim();
      }
      const { titulo, setor, tipo, local, descricao, requisitos, beneficios } = campos;
      if (!titulo) return res.status(400).json({ ok: false, error: 'Título obrigatório' });

      const dbRes = await fetch(`https://api.notion.com/v1/databases/${VAGAS_DB}`, { headers });
      const dbInfo = await dbRes.json();
      if (!dbRes.ok) {
        console.error('Notion schema falhou:', dbInfo.code || dbRes.status, dbInfo.message);
        return res.status(502).json({ ok: false, error: 'Erro de acesso ao Notion.' });
      }

      const schemaProps = dbInfo.properties || {};
      const notionProps = {};

      for (const [nomeCol, def] of Object.entries(schemaProps)) {
        const k = norm(nomeCol);
        if (def.type === 'title') {
          notionProps[nomeCol] = { title: [{ text: { content: titulo } }] };
        } else if (def.type === 'rich_text') {
          if (k.includes('setor') || k.includes('area')) notionProps[nomeCol] = { rich_text: [{ text: { content: setor } }] };
          else if (k.includes('tipo') || k.includes('regime') || k.includes('contrato')) notionProps[nomeCol] = { rich_text: [{ text: { content: tipo } }] };
          else if (k.includes('local') || k.includes('zona')) notionProps[nomeCol] = { rich_text: [{ text: { content: local } }] };
          else if (k.includes('descr') || k.includes('funcao')) notionProps[nomeCol] = { rich_text: [{ text: { content: descricao } }] };
          else if (k.includes('requi') || k.includes('perfil')) notionProps[nomeCol] = { rich_text: [{ text: { content: requisitos } }] };
          else if (k.includes('benef') || k.includes('oferec')) notionProps[nomeCol] = { rich_text: [{ text: { content: beneficios } }] };
        } else if (def.type === 'checkbox' && (k.includes('ativ') || k.includes('visiv') || k.includes('pub'))) {
          notionProps[nomeCol] = { checkbox: true };
        }
      }

      const createRes = await fetch('https://api.notion.com/v1/pages', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          parent: { database_id: VAGAS_DB },
          properties: notionProps
        })
      });

      if (!createRes.ok) {
        const createData = await createRes.json().catch(() => ({}));
        console.error('Notion POST falhou:', createData.message);
        return res.status(502).json({ ok: false, error: 'Não foi possível gravar a vaga.' });
      }

      return res.status(200).json({ ok: true });
    }

    // 3. PATCH: Ativar / Pausar vaga
    if (req.method === 'PATCH') {
      const { id, ativa } = req.body || {};
      if (typeof id !== 'string' || !/^[0-9a-f-]{32,36}$/i.test(id)) {
        return res.status(400).json({ ok: false, error: 'ID inválido' });
      }
      if (typeof ativa !== 'boolean') {
        return res.status(400).json({ ok: false, error: 'Campo "ativa" deve ser verdadeiro ou falso.' });
      }

      // Garante que a página pertence à base de dados de vagas
      const pagRes = await fetch(`https://api.notion.com/v1/pages/${id}`, { headers });
      const pagina = await pagRes.json();
      const dbDaPagina = String(pagina?.parent?.database_id || '').replace(/-/g, '');
      if (!pagRes.ok || dbDaPagina !== VAGAS_DB.replace(/-/g, '')) {
        return res.status(404).json({ ok: false, error: 'Vaga não encontrada.' });
      }

      const dbRes = await fetch(`https://api.notion.com/v1/databases/${VAGAS_DB}`, { headers });
      const dbInfo = await dbRes.json();
      const checkboxCol = Object.entries(dbInfo.properties || {}).find(([, def]) => def.type === 'checkbox');

      if (!checkboxCol) {
        return res.status(400).json({ ok: false, error: 'Crie uma coluna Checkbox (ex: Ativa) na tabela do Notion.' });
      }

      const response = await fetch(`https://api.notion.com/v1/pages/${id}`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({
          properties: { [checkboxCol[0]]: { checkbox: ativa } }
        })
      });

      if (!response.ok) {
        console.error('Notion PATCH falhou:', response.status);
        return res.status(502).json({ ok: false, error: 'Erro ao atualizar estado no Notion.' });
      }
      return res.status(200).json({ ok: true });
    }

    return res.status(405).json({ ok: false });
  } catch (err) {
    console.error('Erro interno /api/vagas:', err);
    return res.status(500).json({ ok: false, error: 'Erro interno.' });
  }
}
