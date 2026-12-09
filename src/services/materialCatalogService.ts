import { sql } from '../config/database';
import { DEFAULT_MATERIALS_CATALOG } from '../config/materials';
import type { MaterialCatalogItem } from '../types/materials';

export async function fetchMaterialsCatalog(onlyActive = true): Promise<MaterialCatalogItem[]> {
  try {
    const rows = onlyActive
      ? await sql`
          SELECT id, name, description, image_url as "imageUrl", badge_text as "badgeText", 
                 has_limit as "hasLimit", max_quantity as "maxQuantity", is_active as "isActive", display_order as "displayOrder"
          FROM materials_catalog
          WHERE is_active = true
          ORDER BY display_order ASC, name ASC;
        `
      : await sql`
          SELECT id, name, description, image_url as "imageUrl", badge_text as "badgeText", 
                 has_limit as "hasLimit", max_quantity as "maxQuantity", is_active as "isActive", display_order as "displayOrder"
          FROM materials_catalog
          ORDER BY display_order ASC, name ASC;
        `;

    if (!rows || rows.length === 0) {
      return [];
    }

    return rows.map((row) => ({
      id: String(row.id),
      name: String(row.name),
      description: String(row.description || ''),
      imageUrl: row.imageUrl ? String(row.imageUrl) : undefined,
      badgeText: row.badgeText ? String(row.badgeText) : undefined,
      hasLimit: Boolean(row.hasLimit),
      maxQuantity: Number(row.maxQuantity) || 1,
      isActive: Boolean(row.isActive),
      displayOrder: Number(row.displayOrder) || 0
    }));
  } catch (err) {
    console.error('Erro ao buscar catálogo de materiais:', err);
    return [];
  }
}

export async function saveCatalogItem(item: MaterialCatalogItem): Promise<boolean> {
  try {
    await sql`
      INSERT INTO materials_catalog (id, name, description, image_url, badge_text, has_limit, max_quantity, is_active, display_order, updated_at)
      VALUES (${item.id}, ${item.name}, ${item.description}, ${item.imageUrl || null}, ${item.badgeText || null}, ${item.hasLimit}, ${item.maxQuantity}, ${item.isActive}, ${item.displayOrder}, CURRENT_TIMESTAMP)
      ON CONFLICT (id) DO UPDATE SET
        name = EXCLUDED.name,
        description = EXCLUDED.description,
        image_url = EXCLUDED.image_url,
        badge_text = EXCLUDED.badge_text,
        has_limit = EXCLUDED.has_limit,
        max_quantity = EXCLUDED.max_quantity,
        is_active = EXCLUDED.is_active,
        display_order = EXCLUDED.display_order,
        updated_at = CURRENT_TIMESTAMP;
    `;
    return true;
  } catch (err) {
    console.error('Erro ao salvar item do catálogo:', err);
    return false;
  }
}

export async function deleteCatalogItem(id: string): Promise<boolean> {
  try {
    await sql`DELETE FROM materials_catalog WHERE id = ${id};`;
    return true;
  } catch (err) {
    console.error('Erro ao remover item do catálogo:', err);
    return false;
  }
}

/**
 * Função explícita caso o administrador queira recarregar os materiais padrão sugeridos
 */
export async function seedDefaultMaterials(): Promise<boolean> {
  try {
    for (const item of DEFAULT_MATERIALS_CATALOG) {
      await sql`
        INSERT INTO materials_catalog (id, name, description, image_url, badge_text, has_limit, max_quantity, is_active, display_order)
        VALUES (${item.id}, ${item.name}, ${item.description}, ${item.imageUrl || null}, ${item.badgeText || null}, ${item.hasLimit}, ${item.maxQuantity}, ${item.isActive}, ${item.displayOrder})
        ON CONFLICT (id) DO NOTHING;
      `;
    }
    return true;
  } catch (err) {
    console.error('Erro ao semear materiais sugeridos:', err);
    return false;
  }
}

