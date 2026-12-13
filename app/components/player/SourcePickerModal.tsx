import React, { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator, Modal, ScrollView, StyleSheet, Text, TouchableOpacity, View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { MaterialCommunityIcons } from '@expo/vector-icons';

import { useAppTheme } from '../../theme/ThemeContext';
import { Spacing, BorderRadius } from '../../theme/spacing';
import { Typography } from '../../theme/typography';
import { usePlayerStore } from '../../store/playerStore';
import { AVAILABLE_SOURCES, sourceLabel, SourceConfigManager } from '../../services/SongSourceConfigManager';
import type { SongResult } from '../../types';

interface Props {
  visible: boolean;
  song: SongResult | null;
  onClose: () => void;
  onSelectSource: (source: string) => Promise<void>;
}

export default function SourcePickerModal({ visible, song, onClose, onSelectSource }: Props) {
  const { colors } = useAppTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const insets = useSafeAreaInsets();

  const [currentSource, setCurrentSource] = useState<string | null>(null);
  const [loadingSource, setLoadingSource] = useState<string | null>(null);

  const id = song?.id;
  const active = usePlayerStore((s) => s.playMusic?.id === id ? s.activeSource : null);
  useEffect(() => {
    let cancelled = false;
    setCurrentSource(null);
    if (visible && id != null) {
      SourceConfigManager.getConfig(id).then((config) => {
        if (!cancelled) setCurrentSource(config?.type === 'manual' ? config.sources[0] : null);
      });
    }
    return () => { cancelled = true; };
  }, [visible, id]);

  const handleSelect = async (sourceKey: string) => {
    if (!song || loadingSource) return;
    setLoadingSource(sourceKey);
    try {
      await onSelectSource(sourceKey);
    } finally {
      setLoadingSource(null);
    }
  };

  return (
    <Modal
      visible={visible}
      animationType="slide"
      transparent
      onRequestClose={onClose}
    >
      <View style={styles.overlay}>
        <TouchableOpacity style={StyleSheet.absoluteFill} onPress={onClose} />
        <View style={[styles.sheet, { backgroundColor: colors.background, paddingBottom: insets.bottom + 16 }]}>
          {/* Handle */}
          <View style={styles.handle} />

          {/* Header */}
          <View style={styles.headerRow}>
            <Text style={[styles.title, { color: colors.text }]}>播放音源</Text>
            <TouchableOpacity onPress={onClose}>
              <MaterialCommunityIcons name="close" size={22} color={colors.textSecondary} />
            </TouchableOpacity>
          </View>
          <Text style={[styles.subtitle, { color: colors.textSecondary }]}>
            {song?.name || '未知歌曲'}{active ? '  ·  当前使用 ' + sourceLabel(active) : ''}
          </Text>

          <Text style={[styles.subtitle, { color: colors.textSecondary }]}>
            {song?.localUri ? '此歌曲来自设备音乐库' : '勾选项只对这首歌生效，下次播放时优先使用。'}
          </Text>
          {!song?.localUri && <ScrollView style={styles.list} showsVerticalScrollIndicator={false}>
            {[{ key: 'auto', label: '自动选择', icon: 'auto-fix' as const, color: colors.primary }, ...AVAILABLE_SOURCES].map((src) => {
              const isActive = (currentSource ?? 'auto') === src.key;
              const isLoading = loadingSource === src.key;
              return (
                <TouchableOpacity
                  key={src.key}
                  style={[
                    styles.sourceItem,
                    { borderBottomColor: colors.divider },
                    isActive && { backgroundColor: colors.primary + '14' },
                  ]}
                  onPress={() => handleSelect(src.key)}
                  activeOpacity={0.6}
                  disabled={!!loadingSource}
                >
                  <View style={[styles.sourceIcon, { backgroundColor: src.color + '20' }]}>
                    <MaterialCommunityIcons name={src.icon} size={20} color={src.color} />
                  </View>
                  <Text style={[styles.sourceLabel, { color: colors.text }]}>{src.label}</Text>
                  {active === src.key && <Text style={{ color: colors.primary, marginRight: 8 }}>当前</Text>}
                  {isLoading ? (
                    <ActivityIndicator size="small" color={colors.primary} />
                  ) : isActive ? (
                    <MaterialCommunityIcons name="check-circle" size={20} color={colors.primary} />
                  ) : null}
                </TouchableOpacity>
              );
            })}

          </ScrollView>}
        </View>
      </View>
    </Modal>
  );
}

function createStyles(colors: any) {
  return StyleSheet.create({
    overlay: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.4)' },
    sheet: {
      borderTopLeftRadius: BorderRadius.xl,
      borderTopRightRadius: BorderRadius.xl,
      maxHeight: '70%',
      paddingHorizontal: Spacing.lg,
      paddingTop: Spacing.sm,
    },
    handle: {
      width: 36, height: 4, borderRadius: 2,
      backgroundColor: colors.textTertiary,
      alignSelf: 'center', marginBottom: Spacing.md,
    },
    headerRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 },
    title: { ...Typography.h3, fontWeight: '700' },
    subtitle: { ...Typography.caption, marginBottom: Spacing.md },
    list: { maxHeight: 340 },
    sourceItem: {
      flexDirection: 'row', alignItems: 'center',
      paddingVertical: Spacing.md, borderBottomWidth: StyleSheet.hairlineWidth,
      borderRadius: BorderRadius.md, paddingHorizontal: Spacing.sm, marginBottom: 2,
    },
    sourceIcon: {
      width: 36, height: 36, borderRadius: 18,
      justifyContent: 'center', alignItems: 'center', marginRight: Spacing.md,
    },
    sourceLabel: { ...Typography.body2, fontWeight: '500', flex: 1 },
  });
}
