export default async function handler(req, res) {
  // Permite chamadas vindas do site institucional imperiotrivial.com
  const origin = req.headers.origin || '';
  if (origin.includes('imperiotrivial.com')) {
    res.setHeader('Access-Control-Allow-Origin', origin);
  } else {
    res.setHeader('Access-Control-Allow-Origin', 'https://imperiotrivial.com');
  }
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'Método não permitido' });
  }

  const { senha } = req.body || {};
  if (!senha) {
    return res.status(400).json({ ok: false, error: 'Senha obrigatória' });
  }

  const NOTION_TOKEN = process.env.NOTION_TOKEN;
  // Verifica em qualquer variável de ID de base de dados configurada no projeto
  const dbIds = [
    process.env.NOTION_USERS_DB_ID,
    process.env.NOTION_ADMIN_DB_ID,
    process.env.NOTION_DATABASE_ID,
    process.env.NOTION_DB_ID
  ].filter(Boolean);

  try {
    for (const dbId of dbIds) {
      const response = await fetch(`https://api.notion.com/v1/databases/${dbId}/query`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${NOTION_TOKEN}`,
          'Notion-Version': '2022-06-28',
          'Content-Type': 'application/json'
        }
      });

      if (!response.ok) continue;
      const data = await response.json();

      const autorizado = (data.results || []).some(page => {
        const props = Object.values(page.properties || {});
        return props.some(prop => {
          if (prop.type === 'rich_text' && prop.rich_text.length > 0) {
            return prop.rich_text.map(t => t.plain_text).join('').trim() === senha.trim();
          }
          if (prop.type === 'title' && prop.title.length > 0) {
            return prop.title.map(t => t.plain_text).join('').trim() === senha.trim();
          }
          return false;
        });
      });

      if (autorizado) {
        return res.status(200).json({ ok: true });
      }
    }

    return res.status(401).json({ ok: false, error: 'Senha inválida' });
  } catch (err) {
    return res.status(500).json({ ok: false, error: 'Erro ao validar no Notion' });
  }
}

