import React from 'react';
import { useSongActionSheet } from '../../hooks/useSongActionSheet';
import { useReparse } from '../../hooks/useReparse';
import SongActionSheet from './SongActionSheet';
import SourcePickerModal from '../player/SourcePickerModal';

export function useTrackMenu(options: Parameters<typeof useSongActionSheet>[0]) {
  const picker = useReparse();
  const menu = useSongActionSheet({ ...options, onReparse: picker.handleOpenReparse });
  return {
    open: menu.handlePress,
    overlays: <>
      <SongActionSheet visible={menu.showSheet} song={menu.actionSong} actions={menu.actionItems} onClose={menu.handleClose} />
      <SourcePickerModal song={picker.reparseSong} visible={picker.reparseVisible}
        onClose={picker.handleCloseReparse} onSelectSource={picker.handleSelectSource} />
    </>,
  };
}
