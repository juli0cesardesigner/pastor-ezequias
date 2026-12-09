import React, { useEffect, useState } from 'react';
import { RotateCcw, Trash2, X } from 'lucide-react';
import type { TrashedScript } from '../../../services/prompterService';

interface PrompterTrashDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  trashedScripts: TrashedScript[];
  onLoad: () => Promise<void>;
  onRestore: (id: number) => Promise<void>;
  onDeleteForever: (id: number) => Promise<void>;
}

export const PrompterTrashDrawer: React.FC<PrompterTrashDrawerProps> = ({
  isOpen,
  onClose,
  trashedScripts,
  onLoad,
  onRestore,
  onDeleteForever,
}) => {
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setIsLoading(true);
    setError(null);
    onLoad()
      .catch(() => setError('Não foi possível abrir a lixeira. Verifique a conexão.'))
      .finally(() => setIsLoading(false));
  }, [isOpen, onLoad]);

  if (!isOpen) return null;

  const run = async (action: () => Promise<void>) => {
    setError(null);
    try {
      await action();
    } catch {
      setError('A ação falhou. Verifique a conexão e tente de novo.');
    }
  };

  return (
    <div className="drafts-drawer-card trash-drawer-card">
      <div className="drafts-card-header">
        <div className="drafts-title">
          <Trash2 size={16} className="text-amber" />
          <span>Lixeira</span>
        </div>
        <button type="button" className="close-sm-btn" onClick={onClose} aria-label="Fechar lixeira">
          <X size={14} />
        </button>
      </div>

      {error && <p className="no-drafts-text">{error}</p>}

      <div className="drafts-list">
        {isLoading && trashedScripts.length === 0 ? (
          <p className="no-drafts-text">Carregando...</p>
        ) : trashedScripts.length === 0 ? (
          <p className="no-drafts-text">A lixeira está vazia.</p>
        ) : (
          trashedScripts.map((script) => (
            <div key={script.id} className="draft-item">
              <div className="draft-info">
                <strong className="draft-item-title">{script.title}</strong>
                <span className="draft-item-date">Excluído em {script.deletedAt}</span>
                <p className="draft-item-preview">{script.content.slice(0, 75)}...</p>
              </div>
              <button
                type="button"
                className="delete-draft-btn"
                onClick={() => run(() => onRestore(script.id))}
                title="Restaurar roteiro"
                aria-label={`Restaurar ${script.title}`}
              >
                <RotateCcw size={14} />
              </button>
              <button
                type="button"
                className="delete-draft-btn"
                onClick={() => {
                  if (window.confirm(`Excluir "${script.title}" para sempre? Isso não pode ser desfeito.`)) {
                    run(() => onDeleteForever(script.id));
                  }
                }}
                title="Excluir para sempre"
                aria-label={`Excluir ${script.title} para sempre`}
              >
                <Trash2 size={14} />
              </button>
            </div>
          ))
        )}
      </div>
    </div>
  );
};
