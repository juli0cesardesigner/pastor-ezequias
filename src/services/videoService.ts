import { sql } from '../config/database';
import { parseWixVideoUrl } from '../utils/wixVideoParser';
import type { CampaignVideo, MediaFolder } from '../types/videos';

export async function fetchCampaignVideos(
  onlyActive = true,
  folderFilter?: MediaFolder
): Promise<CampaignVideo[]> {
  try {

    let rows;
    if (onlyActive) {
      if (folderFilter) {
        rows = await sql`
          SELECT 
            id,
            title,
            video_url as "videoUrl",
            poster_url as "posterUrl",
            raw_wix_url as "rawWixUrl",
            folder,
            is_active as "isActive",
            display_order as "displayOrder",
            download_count as "downloadCount",
            created_at as "createdAt",
            updated_at as "updatedAt"
          FROM campaign_videos
          WHERE is_active = true AND folder = ${folderFilter}
          ORDER BY created_at DESC, id DESC;
        `;
      } else {
        rows = await sql`
          SELECT 
            id,
            title,
            video_url as "videoUrl",
            poster_url as "posterUrl",
            raw_wix_url as "rawWixUrl",
            folder,
            is_active as "isActive",
            display_order as "displayOrder",
            download_count as "downloadCount",
            created_at as "createdAt",
            updated_at as "updatedAt"
          FROM campaign_videos
          WHERE is_active = true
          ORDER BY created_at DESC, id DESC;
        `;
      }
    } else {
      if (folderFilter) {
        rows = await sql`
          SELECT 
            id,
            title,
            video_url as "videoUrl",
            poster_url as "posterUrl",
            raw_wix_url as "rawWixUrl",
            folder,
            is_active as "isActive",
            display_order as "displayOrder",
            download_count as "downloadCount",
            created_at as "createdAt",
            updated_at as "updatedAt"
          FROM campaign_videos
          WHERE folder = ${folderFilter}
          ORDER BY created_at DESC, id DESC;
        `;
      } else {
        rows = await sql`
          SELECT 
            id,
            title,
            video_url as "videoUrl",
            poster_url as "posterUrl",
            raw_wix_url as "rawWixUrl",
            folder,
            is_active as "isActive",
            display_order as "displayOrder",
            download_count as "downloadCount",
            created_at as "createdAt",
            updated_at as "updatedAt"
          FROM campaign_videos
          ORDER BY created_at DESC, id DESC;
        `;
      }
    }

    // SQLite devolve booleanos como 0/1
    return ((rows || []) as unknown as CampaignVideo[]).map((v) => ({ ...v, isActive: Boolean(v.isActive) }));
  } catch (err) {
    console.error('Erro ao buscar mídias da campanha:', err);
    return [];
  }
}

export async function saveCampaignVideo(
  video: Partial<CampaignVideo> & { id: string; title: string; videoUrl: string }
): Promise<boolean> {
  try {

    // Garante que URLs do Wix sejam devidamente parseadas se necessário
    const parsed = parseWixVideoUrl(video.rawWixUrl || video.videoUrl);
    const finalVideoUrl = video.videoUrl || parsed.videoUrl;
    const finalPosterUrl = video.posterUrl || parsed.posterUrl || null;
    const rawUrl = video.rawWixUrl || video.videoUrl;
    const folder = video.folder || 'videos';
    const isActive = video.isActive ?? true;
    const displayOrder = Number(video.displayOrder ?? 0);

    await sql`
      INSERT INTO campaign_videos (
        id,
        title,
        video_url,
        poster_url,
        raw_wix_url,
        folder,
        is_active,
        display_order,
        download_count,
        updated_at
      ) VALUES (
        ${video.id},
        ${video.title},
        ${finalVideoUrl},
        ${finalPosterUrl},
        ${rawUrl},
        ${folder},
        ${isActive},
        ${displayOrder},
        ${video.downloadCount ?? 0},
        CURRENT_TIMESTAMP
      )
      ON CONFLICT (id) DO UPDATE SET
        title = EXCLUDED.title,
        video_url = EXCLUDED.video_url,
        poster_url = EXCLUDED.poster_url,
        raw_wix_url = EXCLUDED.raw_wix_url,
        folder = EXCLUDED.folder,
        is_active = EXCLUDED.is_active,
        display_order = EXCLUDED.display_order,
        updated_at = CURRENT_TIMESTAMP;
    `;

    return true;
  } catch (err) {
    console.error('Erro ao salvar mídia da campanha:', err);
    return false;
  }
}

export async function deleteCampaignVideo(id: string): Promise<boolean> {
  try {
    await sql`
      DELETE FROM campaign_videos WHERE id = ${id};
    `;
    return true;
  } catch (err) {
    console.error('Erro ao excluir mídia da campanha:', err);
    return false;
  }
}

export async function incrementVideoDownloadCount(id: string): Promise<void> {
  try {
    await sql`
      UPDATE campaign_videos
      SET download_count = download_count + 1
      WHERE id = ${id};
    `;
  } catch (err) {
    console.warn('Erro ao incrementar contagem de download:', err);
  }
}
