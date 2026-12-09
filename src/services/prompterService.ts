import { sql } from '../config/database';

export interface CloudScript {
  id: number;
  title: string;
  content: string;
  category: string;
  isPinned: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface TrashedScript extends CloudScript {
  deletedAt: string;
}

// Datas exibidas no horário de Brasília (UTC-3, sem horário de verão desde 2019)

/**
 * Busca todos os roteiros salvos no banco de dados
 */
export async function fetchCloudScripts(): Promise<CloudScript[]> {
  try {
    const rows = await sql`
      SELECT 
        id, 
        title, 
        content, 
        category, 
        is_pinned as "isPinned", 
        strftime('%d/%m/%Y %H:%M', created_at, '-3 hours') as "createdAt", 
        strftime('%d/%m/%Y %H:%M', updated_at, '-3 hours') as "updatedAt"
      FROM teleprompter_scripts
      WHERE deleted_at IS NULL
      ORDER BY is_pinned DESC, updated_at DESC;
    `;

    return rows.map((r) => ({
      id: Number(r.id),
      title: String(r.title),
      content: String(r.content),
      category: String(r.category || 'Geral'),
      isPinned: Boolean(r.isPinned),
      createdAt: String(r.createdAt),
      updatedAt: String(r.updatedAt),
    }));
  } catch (err) {
    console.error('Erro ao buscar roteiros na nuvem:', err);
    throw err;
  }
}

/**
 * Salva ou atualiza um roteiro no banco de dados Neon
 */
export async function saveCloudScript(data: {
  id?: number | null;
  title: string;
  content: string;
  category?: string;
  isPinned?: boolean;
}): Promise<CloudScript> {
  try {
    const finalTitle = data.title.trim() || 'Roteiro sem título';
    const finalContent = data.content.trim();
    const finalCategory = data.category?.trim() || 'Geral';
    const finalPinned = Boolean(data.isPinned);

    if (data.id) {
      // Atualizar existente
      const rows = await sql`
        UPDATE teleprompter_scripts
        SET 
          title = ${finalTitle},
          content = ${finalContent},
          category = ${finalCategory},
          is_pinned = ${finalPinned},
          updated_at = CURRENT_TIMESTAMP
        WHERE id = ${data.id}
        RETURNING 
          id, 
          title, 
          content, 
          category, 
          is_pinned as "isPinned", 
          strftime('%d/%m/%Y %H:%M', created_at, '-3 hours') as "createdAt", 
          strftime('%d/%m/%Y %H:%M', updated_at, '-3 hours') as "updatedAt";
      `;

      const r = rows[0];
      return {
        id: Number(r.id),
        title: String(r.title),
        content: String(r.content),
        category: String(r.category || 'Geral'),
        isPinned: Boolean(r.isPinned),
        createdAt: String(r.createdAt),
        updatedAt: String(r.updatedAt),
      };
    } else {
      // Inserir novo
      const rows = await sql`
        INSERT INTO teleprompter_scripts (title, content, category, is_pinned)
        VALUES (${finalTitle}, ${finalContent}, ${finalCategory}, ${finalPinned})
        RETURNING 
          id, 
          title, 
          content, 
          category, 
          is_pinned as "isPinned", 
          strftime('%d/%m/%Y %H:%M', created_at, '-3 hours') as "createdAt", 
          strftime('%d/%m/%Y %H:%M', updated_at, '-3 hours') as "updatedAt";
      `;

      const r = rows[0];
      return {
        id: Number(r.id),
        title: String(r.title),
        content: String(r.content),
        category: String(r.category || 'Geral'),
        isPinned: Boolean(r.isPinned),
        createdAt: String(r.createdAt),
        updatedAt: String(r.updatedAt),
      };
    }
  } catch (err) {
    console.error('Erro ao salvar roteiro na nuvem:', err);
    throw err;
  }
}

/**
 * Move um roteiro para a lixeira (pode ser restaurado depois)
 */
export async function moveCloudScriptToTrash(id: number): Promise<void> {
  await sql`UPDATE teleprompter_scripts SET deleted_at = CURRENT_TIMESTAMP WHERE id = ${id}`;
}

/**
 * Roteiros na lixeira, do excluído mais recentemente ao mais antigo
 */
export async function fetchTrashedScripts(): Promise<TrashedScript[]> {
  const rows = await sql`
    SELECT
      id,
      title,
      content,
      category,
      is_pinned as "isPinned",
      strftime('%d/%m/%Y %H:%M', created_at, '-3 hours') as "createdAt",
      strftime('%d/%m/%Y %H:%M', updated_at, '-3 hours') as "updatedAt",
      strftime('%d/%m/%Y %H:%M', deleted_at, '-3 hours') as "deletedAt"
    FROM teleprompter_scripts
    WHERE deleted_at IS NOT NULL
    ORDER BY deleted_at DESC;
  `;
  return rows.map((r) => ({
    id: Number(r.id),
    title: String(r.title),
    content: String(r.content),
    category: String(r.category || 'Geral'),
    isPinned: Boolean(r.isPinned),
    createdAt: String(r.createdAt),
    updatedAt: String(r.updatedAt),
    deletedAt: String(r.deletedAt),
  }));
}

/**
 * Tira um roteiro da lixeira
 */
export async function restoreCloudScript(id: number): Promise<void> {
  await sql`UPDATE teleprompter_scripts SET deleted_at = NULL WHERE id = ${id}`;
}

/**
 * Exclui definitivamente um roteiro que já está na lixeira
 */
export async function deleteCloudScriptForever(id: number): Promise<void> {
  // Só apaga o que já está na lixeira: evita apagar de vez um roteiro ativo por engano
  await sql`DELETE FROM teleprompter_scripts WHERE id = ${id} AND deleted_at IS NOT NULL`;
}
