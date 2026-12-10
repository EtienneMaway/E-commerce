import { useMemo, useState } from 'react';
import { Pressable, ScrollView, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { useT } from '../../lib/i18n';
import { useBrand } from '../../lib/theme';
import { FormModal } from '../ui/FormModal';
import { Icon } from '../ui/Icon';

const PAGE_SIZE = 10;

export interface BrowseItem {
  /** Unique key, returned by `onPick`. */
  readonly key: string;
  /** Row title (and what search matches). */
  readonly label: string;
  /** Right-aligned detail, e.g. "615 in stock · 340 FC". */
  readonly meta?: string;
}

interface Props {
  readonly visible: boolean;
  readonly title: string;
  readonly items: readonly BrowseItem[];
  readonly emptyText: string;
  readonly onPick: (key: string) => void;
  readonly onClose: () => void;
}

/**
 * Browse every product and pick ONE — search + pages of 10. Render it inside
 * the form's own modal (like ProductPickerSheet) so it stacks on iOS too.
 * Picking a row calls `onPick`; the caller closes the sheet.
 */
export function ProductBrowseSheet({ visible, ...rest }: Props) {
  // Mount fresh on each open so search and page start clean.
  return visible ? <BrowseBody {...rest} /> : null;
}

function BrowseBody({ title, items, emptyText, onPick, onClose }: Omit<Props, 'visible'>) {
  const t = useT();
  const b = t.productBrowse;
  const brand = useBrand();
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return q ? items.filter((i) => i.label.toLowerCase().includes(q)) : items;
  }, [items, search]);
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const current = Math.min(page, pages);
  const start = (current - 1) * PAGE_SIZE;
  const slice = filtered.slice(start, start + PAGE_SIZE);

  return (
    <FormModal visible onRequestClose={onClose}>
      <View className="flex-1 px-6 pt-6">
        <View className="flex-row justify-between items-center mb-4">
          <Text className="font-bold text-2xl text-text flex-1 pr-3">{title}</Text>
          <TouchableOpacity onPress={onClose} hitSlop={10}>
            <Text className="text-primary font-medium">{t.common.cancel}</Text>
          </TouchableOpacity>
        </View>

        <View className="flex-row items-center border rounded-2xl px-4 bg-card border-border">
          <Icon name="search" size={16} tone="muted" />
          <TextInput
            value={search}
            onChangeText={(v) => {
              setSearch(v);
              setPage(1);
            }}
            autoFocus
            autoCapitalize="none"
            placeholder={b.search}
            placeholderTextColor={brand.mutedSubtle}
            className="flex-1 py-3 px-2 text-text"
          />
        </View>

        <Text className="text-muted text-xs mt-3 mb-2">
          {filtered.length > 0 ? b.showing(start + 1, start + slice.length, filtered.length) : ''}
        </Text>

        <ScrollView className="flex-1 bg-card border border-border rounded-2xl" keyboardShouldPersistTaps="handled">
          {items.length === 0 ? (
            <Text className="text-muted text-sm px-4 py-4">{emptyText}</Text>
          ) : slice.length === 0 ? (
            <Text className="text-muted text-sm px-4 py-4">{b.noMatch}</Text>
          ) : (
            slice.map((i) => (
              <Pressable
                key={i.key}
                onPress={() => onPick(i.key)}
                className="flex-row items-center gap-3 px-4 py-3.5 border-b border-border-subtle active:bg-surface"
              >
                <Text className="text-text text-sm font-semibold flex-1 capitalize">{i.label}</Text>
                {i.meta ? <Text className="text-muted text-xs">{i.meta}</Text> : null}
                <Icon name="plus" size={16} tone="muted" />
              </Pressable>
            ))
          )}
        </ScrollView>

        <View className="flex-row items-center justify-between py-3 mb-4">
          <TouchableOpacity
            disabled={current <= 1}
            onPress={() => setPage(current - 1)}
            className={`flex-row items-center gap-1 px-3 py-2 rounded-full border border-border ${current <= 1 ? 'opacity-40' : ''}`}
          >
            <Icon name="chevron-left" size={16} tone="text" />
            <Text className="text-text text-xs">{b.prev}</Text>
          </TouchableOpacity>
          <Text className="text-muted text-xs">{b.pageOf(current, pages)}</Text>
          <TouchableOpacity
            disabled={current >= pages}
            onPress={() => setPage(current + 1)}
            className={`flex-row items-center gap-1 px-3 py-2 rounded-full border border-border ${current >= pages ? 'opacity-40' : ''}`}
          >
            <Text className="text-text text-xs">{b.next}</Text>
            <Icon name="chevron-right" size={16} tone="text" />
          </TouchableOpacity>
        </View>
      </View>
    </FormModal>
  );
}
