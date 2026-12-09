import { useState, useCallback, useEffect, useMemo } from 'react';
import {
  fetchCloudScripts,
  saveCloudScript,
  moveCloudScriptToTrash,
  fetchTrashedScripts,
  restoreCloudScript,
  deleteCloudScriptForever,
  type CloudScript,
  type TrashedScript,
} from '../../../services/prompterService';

const CLOUD_CACHE_KEY = 'teleprompter_cloud_cache';

interface CloudCache {
  savedAt: string;
  scripts: CloudScript[];
}

function readCloudCache(): CloudCache | null {
  try {
    const raw = localStorage.getItem(CLOUD_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && Array.isArray(parsed.scripts) ? parsed : null;
  } catch {
    return null;
  }
}

function writeCloudCache(scripts: CloudScript[]): void {
  try {
    const cache: CloudCache = {
      savedAt: new Date().toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }),
      scripts,
    };
    localStorage.setItem(CLOUD_CACHE_KEY, JSON.stringify(cache));
  } catch {
    // Cota cheia: segue sem cópia local
  }
}

export const usePrompterCloud = () => {
  // Começa com a cópia local: a lista aparece na hora, mesmo sem internet
  const [cloudScripts, setCloudScripts] = useState<CloudScript[]>(() => readCloudCache()?.scripts ?? []);
  const [isLoadingCloud, setIsLoadingCloud] = useState<boolean>(false);
  const [cloudError, setCloudError] = useState<string | null>(null);
  const [isOffline, setIsOffline] = useState<boolean>(false);
  const [activeCloudScript, setActiveCloudScript] = useState<CloudScript | null>(null);
  const [trashedScripts, setTrashedScripts] = useState<TrashedScript[]>([]);

  // Busca por texto
  const [searchQuery, setSearchQuery] = useState<string>('');

  // Carregar lista de roteiros do Neon DB (com cópia local para uso sem internet)
  const loadCloudScripts = useCallback(async () => {
    setIsLoadingCloud(true);
    setCloudError(null);
    try {
      const data = await fetchCloudScripts();
      setCloudScripts(data);
      writeCloudCache(data);
      setIsOffline(false);
    } catch (err) {
      console.error('Erro ao conectar ao Neon DB:', err);
      const cache = readCloudCache();
      setIsOffline(true);
      setCloudError(
        cache
          ? `Sem conexão. Mostrando os roteiros salvos neste aparelho (de ${cache.savedAt}).`
          : 'Sem conexão e nenhum roteiro salvo neste aparelho ainda.'
      );
    } finally {
      setIsLoadingCloud(false);
    }
  }, []);

  useEffect(() => {
    loadCloudScripts();
    // Sincroniza sozinho quando a internet volta
    window.addEventListener('online', loadCloudScripts);
    return () => window.removeEventListener('online', loadCloudScripts);
  }, [loadCloudScripts]);

  // Lista filtrada em memória apenas por busca textual
  const filteredCloudScripts = useMemo(() => {
    return cloudScripts.filter((script) => {
      const q = searchQuery.toLowerCase().trim();
      return (
        !q ||
        script.title.toLowerCase().includes(q) ||
        script.content.toLowerCase().includes(q)
      );
    });
  }, [cloudScripts, searchQuery]);

  // Salvar novo ou atualizar script existente
  const saveScript = useCallback(
    async (params: {
      id?: number | null;
      title: string;
      content: string;
      category?: string;
    }): Promise<CloudScript> => {
      const saved = await saveCloudScript(params);
      setActiveCloudScript(saved);
      setCloudScripts((prev) => {
        const idx = prev.findIndex((s) => s.id === saved.id);
        const next = idx >= 0 ? prev.map((s) => (s.id === saved.id ? saved : s)) : [saved, ...prev];
        writeCloudCache(next);
        return next;
      });
      return saved;
    },
    []
  );

  // Mover para a lixeira
  const removeScript = useCallback(
    async (id: number): Promise<void> => {
      await moveCloudScriptToTrash(id);
      setCloudScripts((prev) => {
        const next = prev.filter((s) => s.id !== id);
        writeCloudCache(next);
        return next;
      });
      setActiveCloudScript((prev) => (prev?.id === id ? null : prev));
    },
    []
  );

  const loadTrash = useCallback(async () => {
    setTrashedScripts(await fetchTrashedScripts());
  }, []);

  const restoreScript = useCallback(
    async (id: number): Promise<void> => {
      await restoreCloudScript(id);
      setTrashedScripts((prev) => prev.filter((s) => s.id !== id));
      await loadCloudScripts();
    },
    [loadCloudScripts]
  );

  const deleteScriptForever = useCallback(async (id: number): Promise<void> => {
    await deleteCloudScriptForever(id);
    setTrashedScripts((prev) => prev.filter((s) => s.id !== id));
  }, []);

  return {
    cloudScripts,
    filteredCloudScripts,
    isLoadingCloud,
    cloudError,
    isOffline,
    activeCloudScript,
    setActiveCloudScript,
    loadCloudScripts,
    saveScript,
    removeScript,
    trashedScripts,
    loadTrash,
    restoreScript,
    deleteScriptForever,
    searchQuery,
    setSearchQuery,
  };
};
