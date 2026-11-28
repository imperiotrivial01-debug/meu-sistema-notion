export default async function handler(req, res) {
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
  // Limpa possíveis caracteres extras caso tenhas colado o URL inteiro do Notion em vez de só os 32 caracteres
  const rawDb = (process.env.NOTION_VAGAS_ID || '').trim();
  const matchId = rawDb.match(/[a-f0-9]{32}/i);
  const VAGAS_DB = matchId ? matchId[0] : rawDb;

  if (!NOTION_TOKEN || !VAGAS_DB) {
    return res.status(500).json({ ok: false, error: 'Falta configurar NOTION_VAGAS_ID na Vercel.' });
  }

  const headers = {
    'Authorization': `Bearer ${NOTION_TOKEN}`,
    'Notion-Version': '2022-06-28',
    'Content-Type': 'application/json'
  };

  // Função auxiliar que ignora acentos e maiúsculas para encontrar a coluna certa
  const norm = (str) => String(str || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

  try {
    // 1. GET: Lista as vagas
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
        return res.status(500).json({
          ok: false,
          error: `Notion recusou a leitura (${data.code || response.status}): ${data.message || 'Verifique se conectou a integração na página do Notion.'}`
        });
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

      return res.status(200).json({ ok: true, vagas });
    }

    // 2. POST: Descobre primeiro os nomes exatos das colunas da tua tabela no Notion e grava
    if (req.method === 'POST') {
      const { titulo, setor, tipo, local, descricao, requisitos, beneficios } = req.body || {};
      if (!titulo) return res.status(400).json({ ok: false, error: 'Título obrigatório' });

      const dbRes = await fetch(`https://api.notion.com/v1/databases/${VAGAS_DB}`, { headers });
      const dbInfo = await dbRes.json();
      if (!dbRes.ok) {
        return res.status(500).json({
          ok: false,
          error: `Erro de acesso ao Notion (${dbInfo.code || dbRes.status}): ${dbInfo.message || 'Conecte a integração na página do Notion.'}`
        });
      }

      const schemaProps = dbInfo.properties || {};
      const notionProps = {};

      for (const [nomeCol, def] of Object.entries(schemaProps)) {
        const k = norm(nomeCol);
        if (def.type === 'title') {
          notionProps[nomeCol] = { title: [{ text: { content: titulo } }] };
        } else if (def.type === 'rich_text') {
          if (k.includes('setor') || k.includes('area')) notionProps[nomeCol] = { rich_text: [{ text: { content: setor || '' } }] };
          else if (k.includes('tipo') || k.includes('regime') || k.includes('contrato')) notionProps[nomeCol] = { rich_text: [{ text: { content: tipo || '' } }] };
          else if (k.includes('local') || k.includes('zona')) notionProps[nomeCol] = { rich_text: [{ text: { content: local || '' } }] };
          else if (k.includes('descr') || k.includes('funcao')) notionProps[nomeCol] = { rich_text: [{ text: { content: descricao || '' } }] };
          else if (k.includes('requi') || k.includes('perfil')) notionProps[nomeCol] = { rich_text: [{ text: { content: requisitos || '' } }] };
          else if (k.includes('benef') || k.includes('oferec')) notionProps[nomeCol] = { rich_text: [{ text: { content: beneficios || '' } }] };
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

      const createData = await createRes.json();
      if (!createRes.ok) {
        return res.status(500).json({
          ok: false,
          error: `Notion recusou gravar: ${createData.message || 'Verifique os campos.'}`
        });
      }

      return res.status(200).json({ ok: true });
    }

    // 3. PATCH: Ativar / Pausar vaga
    if (req.method === 'PATCH') {
      const { id, ativa } = req.body || {};
      if (!id) return res.status(400).json({ ok: false, error: 'ID obrigatório' });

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
          properties: { [checkboxCol[0]]: { checkbox: Boolean(ativa) } }
        })
      });

      if (!response.ok) return res.status(500).json({ ok: false, error: 'Erro ao atualizar estado no Notion.' });
      return res.status(200).json({ ok: true });
    }

    return res.status(405).json({ ok: false });
  } catch (err) {
    return res.status(500).json({ ok: false, error: 'Erro interno: ' + err.message });
  }
}
