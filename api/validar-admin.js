export default async function handler(req, res) {
  const origin = req.headers.origin || '';
  if (origin.includes('imperiotrivial.com')) {
    res.setHeader('Access-Control-Allow-Origin', origin);
  } else {
    res.setHeader('Access-Control-Allow-Origin', 'https://imperiotrivial.com');
  }
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ ok: false });

  const { senha } = req.body || {};
  if (!senha) return res.status(400).json({ ok: false });

  const senhaLimpa = String(senha).trim();

  // 1. Verifica também contra SENHA_DO_APLICATIVO se existir
  if (process.env.SENHA_DO_APLICATIVO && senhaLimpa === process.env.SENHA_DO_APLICATIVO.trim()) {
    return res.status(200).json({ ok: true });
  }

  // 2. Consulta diretamente a base de dados NOTION_USERS_ID
  const NOTION_TOKEN = process.env.NOTION_TOKEN;
  const USERS_DB = process.env.NOTION_USERS_ID;

  if (!NOTION_TOKEN || !USERS_DB) {
    return res.status(500).json({ ok: false, error: 'Variáveis NOTION_TOKEN ou NOTION_USERS_ID ausentes' });
  }

  try {
    const response = await fetch(`https://api.notion.com/v1/databases/${USERS_DB}/query`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${NOTION_TOKEN}`,
        'Notion-Version': '2022-06-28',
        'Content-Type': 'application/json'
      }
    });

    const data = await response.json();
    if (!response.ok) {
      return res.status(500).json({ ok: false, error: 'Erro ao consultar NOTION_USERS_ID' });
    }

    const autorizado = (data.results || []).some(page => {
      const props = Object.values(page.properties || {});
      return props.some(prop => {
        if (prop.type === 'rich_text' && prop.rich_text.length > 0) {
          return prop.rich_text.map(t => t.plain_text).join('').trim() === senhaLimpa;
        }
        if (prop.type === 'title' && prop.title.length > 0) {
          return prop.title.map(t => t.plain_text).join('').trim() === senhaLimpa;
        }
        if (prop.type === 'number' && prop.number !== null) {
          return String(prop.number).trim() === senhaLimpa;
        }
        return false;
      });
    });

    if (autorizado) {
      return res.status(200).json({ ok: true });
    }
    return res.status(401).json({ ok: false, error: 'Senha inválida' });
  } catch (err) {
    return res.status(500).json({ ok: false, error: 'Falha interna' });
  }
}
