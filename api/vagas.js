export default async function handler(req, res) {
  // Permite que tanto o site público como a área restrita comuniquem com esta API
  const origin = req.headers.origin || '';
  if (origin.includes('imperiotrivial.com')) {
    res.setHeader('Access-Control-Allow-Origin', origin);
  } else {
    res.setHeader('Access-Control-Allow-Origin', '*');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') return res.status(200).end();

  const NOTION_TOKEN = process.env.NOTION_TOKEN;
  const VAGAS_DB = process.env.NOTION_VAGAS_ID;

  if (!NOTION_TOKEN || !VAGAS_DB) {
    return res.status(500).json({ ok: false, error: 'NOTION_TOKEN ou NOTION_VAGAS_ID não configurados' });
  }

  const headers = {
    'Authorization': `Bearer ${NOTION_TOKEN}`,
    'Notion-Version': '2022-06-28',
    'Content-Type': 'application/json'
  };

  try {
    // 1. GET: Lista todas as vagas (o site público filtra pelas ativas; o admin vê todas)
    if (req.method === 'GET') {
      const response = await fetch(`https://api.notion.com/v1/databases/${VAGAS_DB}/query`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          sorts: [{ timestamp: 'created_time', direction: 'descending' }]
        })
      });

      const data = await response.json();
      if (!response.ok) return res.status(500).json({ ok: false, error: 'Erro ao ler Notion' });

      const getText = (prop) => {
        if (!prop) return '';
        if (prop.type === 'title') return prop.title.map(t => t.plain_text).join('');
        if (prop.type === 'rich_text') return prop.rich_text.map(t => t.plain_text).join('');
        return '';
      };

      const vagas = (data.results || []).map(page => {
        const p = page.properties;
        return {
          id: page.id,
          titulo: getText(p.Titulo),
          setor: getText(p.Setor),
          tipo: getText(p.Tipo),
          local: getText(p.Local),
          descricao: getText(p.Descricao),
          requisitos: getText(p.Requisitos).split('\n').filter(Boolean),
          beneficios: getText(p.Beneficios).split('\n').filter(Boolean),
          ativa: p.Ativa ? p.Ativa.checkbox : true
        };
      });

      return res.status(200).json({ ok: true, vagas });
    }

    // 2. POST: Cria uma nova vaga no Notion (chamado pela Área Restrita)
    if (req.method === 'POST') {
      const { titulo, setor, tipo, local, descricao, requisitos, beneficios } = req.body || {};
      if (!titulo) return res.status(400).json({ ok: false, error: 'Título obrigatório' });

      const response = await fetch('https://api.notion.com/v1/pages', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          parent: { database_id: VAGAS_DB },
          properties: {
            Titulo: { title: [{ text: { content: titulo } }] },
            Setor: { rich_text: [{ text: { content: setor || 'Telecomunicações & Redes' } }] },
            Tipo: { rich_text: [{ text: { content: tipo || 'Tempo integral · Presencial' } }] },
            Local: { rich_text: [{ text: { content: local || 'Portugal' } }] },
            Descricao: { rich_text: [{ text: { content: descricao || '' } }] },
            Requisitos: { rich_text: [{ text: { content: requisitos || '' } }] },
            Beneficios: { rich_text: [{ text: { content: beneficios || '' } }] },
            Ativa: { checkbox: true }
          }
        })
      });

      if (!response.ok) return res.status(500).json({ ok: false, error: 'Erro ao gravar vaga no Notion' });
      return res.status(200).json({ ok: true });
    }

    // 3. PATCH: Ativa ou desativa uma vaga existente (chamado pela Área Restrita)
    if (req.method === 'PATCH') {
      const { id, ativa } = req.body || {};
      if (!id) return res.status(400).json({ ok: false, error: 'ID obrigatório' });

      const response = await fetch(`https://api.notion.com/v1/pages/${id}`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({
          properties: { Ativa: { checkbox: Boolean(ativa) } }
        })
      });

      if (!response.ok) return res.status(500).json({ ok: false, error: 'Erro ao atualizar estado' });
      return res.status(200).json({ ok: true });
    }

    return res.status(405).json({ ok: false });
  } catch (err) {
    return res.status(500).json({ ok: false, error: 'Erro interno no servidor' });
  }
}
