import React, { useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useAppTheme } from '../../theme/ThemeContext';
import { useSettingsStore } from '../../store/settingsStore';
import { arrangeSections, moveSection, type SectionOrder } from '../../utils/sectionOrder';

type Props = {
  area: 'home' | 'profile';
  items: readonly { key: string; label: string }[];
};

export default function SectionEditor({ area, items }: Props) {
  const { colors } = useAppTheme();
  const insets = useSafeAreaInsets();
  const [draft, setDraft] = useState<SectionOrder | null>(null);
  const saved = useSettingsStore(s => s.sections[area]);
  const { ordered, visible } = arrangeSections(items, draft ?? saved);
  const title = area === 'home' ? '编辑首页' : '编辑快捷入口';
  const reset = { order: items.map(item => item.key), hidden: [] };
  const cancel = () => setDraft(null);
  return (
    <>
      <Pressable accessibilityLabel={title} accessibilityRole="button" style={styles.button}
        onPress={() => setDraft(saved ?? reset)}>
        <MaterialCommunityIcons name="tune-variant" size={22} color={colors.text} />
      </Pressable>
      {draft && <Modal transparent animationType="fade" onRequestClose={cancel}>
        <View style={styles.overlay}>
          <Pressable style={StyleSheet.absoluteFill} onPress={cancel} accessibilityLabel="取消编辑" />
          <View style={[styles.sheet, { backgroundColor: colors.surface, paddingBottom: 8 + insets.bottom }]}>
            <View style={styles.row}>
              <Text style={{ flex: 1, fontSize: 19, fontWeight: '700', color: colors.text }}>{title}</Text>
              <Pressable onPress={() => setDraft(reset)} style={styles.button}>
                <Text style={{ color: colors.textSecondary }}>恢复默认</Text>
              </Pressable>
            </View>
            <ScrollView>
              {ordered.map(({ key, label }, index) => {
                const shown = visible.some(item => item.key === key);
                return <View style={[styles.row, { borderTopWidth: StyleSheet.hairlineWidth, borderColor: colors.divider }]} key={key}>
                  <Text style={{ flex: 1, color: shown ? colors.text : colors.textSecondary, fontSize: 15 }}>{label}</Text>
                  {([-1, 1] as const).map(step => {
                    const disabled = !ordered[index + step];
                    return <Pressable key={step} disabled={disabled} style={styles.button}
                      accessibilityLabel={(step < 0 ? '上移' : '下移') + label}
                      onPress={() => setDraft({ ...draft, order: moveSection(ordered.map(item => item.key), index, step) })}>
                      <MaterialCommunityIcons name={step < 0 ? 'arrow-up' : 'arrow-down'} size={19}
                        color={disabled ? colors.divider : colors.textSecondary} />
                    </Pressable>;
                  })}
                  <Switch value={shown} disabled={shown && visible.length === 1} accessibilityLabel={label}
                    trackColor={{ true: colors.primary }} onValueChange={on => setDraft({ ...draft,
                      hidden: on ? draft.hidden.filter(id => id !== key) : [...draft.hidden, key],
                    })} />
                </View>;
              })}
            </ScrollView>
            <View style={styles.row}>
              <Pressable style={[styles.button, { flex: 1 }]} onPress={cancel}>
                <Text style={{ color: colors.textSecondary }}>取消</Text>
              </Pressable>
              <Pressable style={[styles.button, { flex: 2, backgroundColor: colors.primary, borderRadius: 22 }]}
                onPress={() => { useSettingsStore.getState().saveSections(area, draft); cancel(); }}>
                <Text style={{ color: '#fff', fontSize: 16, fontWeight: '600' }}>完成</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>}
    </>
  );
}

const styles = StyleSheet.create({
  button: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  overlay: { flex: 1, backgroundColor: '#0007', justifyContent: 'flex-end' },
  sheet: { borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: 20, maxHeight: '85%' },
  row: { flexDirection: 'row', alignItems: 'center', minHeight: 54 },
});
