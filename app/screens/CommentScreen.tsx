import { useNavigation, useRoute } from '@react-navigation/native';
import React from 'react';
import { View, TouchableOpacity, Text } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import CommentList from '../components/comment/CommentList';
import { useAppTheme } from '../theme/ThemeContext';
import type { RootStackScreenProps } from '../types';

export default function CommentScreen() {
  const route = useRoute<RootStackScreenProps<'Comment'>['route']>();
  const navigation = useNavigation();
  const { colors } = useAppTheme();
  const insets = useSafeAreaInsets();
  const { id, type } = route.params;
  return (
    <View style={{ flex: 1, backgroundColor: colors.background, paddingTop: insets.top, paddingBottom: insets.bottom + 72 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', padding: 12 }}>
        <TouchableOpacity onPress={navigation.goBack} accessibilityLabel="返回" hitSlop={10}>
          <MaterialCommunityIcons name="chevron-left" size={26} color={colors.text} />
        </TouchableOpacity>
        <Text style={{ color: colors.text, fontSize: 18, fontWeight: '700', marginLeft: 12 }}>
          {type === 'music' ? '歌曲评论' : '评论'}
        </Text>
      </View>
      <CommentList type={type} songId={type === 'music' ? id : undefined} albumId={type === 'album' ? id : undefined}
        mvId={type === 'mv' ? id : undefined} playlistId={type === 'playlist' ? id : undefined} />
    </View>
  );
}
