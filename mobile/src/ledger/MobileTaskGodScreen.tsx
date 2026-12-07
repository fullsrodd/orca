import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View
} from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { useLocalSearchParams, useRouter } from 'expo-router'
import {
  AlertCircle,
  ArrowLeft,
  ChevronRight,
  FolderKanban,
  RefreshCw,
  Search
} from 'lucide-react-native'
import type {
  LedgerContext,
  LedgerOverview,
  LedgerOverviewNode
} from '../../../src/shared/orchimera/ledger-types'
import { useHostClient } from '../transport/connection/host-client-hooks'
import { colors } from '../theme/hub-theme'
import {
  readMobileLedgerContext,
  readMobileLedgerOverview,
  runMobileLedgerAction
} from './mobile-ledger-operations'
import { CLOSED_TASK_STATES, MobileTaskGodDetail, TASK_STATE_LABEL } from './MobileTaskGodDetail'
import { styles } from './mobile-taskgod-styles'

type Filter = 'attention' | 'active' | 'planned' | 'all'

const FILTERS: { id: Filter; label: string }[] = [
  { id: 'attention', label: '要対応' },
  { id: 'active', label: '進行中' },
  { id: 'planned', label: '予定' },
  { id: 'all', label: 'すべて' }
]

const normalize = (value: string) => value.normalize('NFKC').toLowerCase()

function WorkRow({
  item,
  project,
  childCount,
  onPress
}: {
  item: LedgerOverviewNode
  project: boolean
  childCount: number
  onPress: () => void
}) {
  return (
    <Pressable style={styles.row} onPress={onPress} accessibilityRole="button">
      {project ? (
        <FolderKanban size={17} color={colors.textSecondary} />
      ) : (
        <View style={styles.workDot} />
      )}
      <View style={styles.rowBody}>
        <Text style={styles.rowTitle} numberOfLines={2}>
          {item.title}
        </Text>
        <View style={styles.metaLine}>
          <Text style={styles.meta}>{TASK_STATE_LABEL[item.state] ?? item.state}</Text>
          {project && childCount ? <Text style={styles.meta}>{childCount}件</Text> : null}
          {item.openAsks ? <Text style={styles.attention}>確認 {item.openAsks}</Text> : null}
        </View>
      </View>
      <ChevronRight size={16} color={colors.textMuted} />
    </Pressable>
  )
}

export function MobileTaskGodScreen() {
  const { hostId, item } = useLocalSearchParams<{ hostId: string; item?: string }>()
  const router = useRouter()
  const { client, state: connection } = useHostClient(hostId)
  const [overview, setOverview] = useState<LedgerOverview | null>(null)
  const [context, setContext] = useState<LedgerContext | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [filter, setFilter] = useState<Filter>('active')
  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [answeringAskId, setAnsweringAskId] = useState<string | null>(null)
  const consumedRouteItem = useRef<string | null>(null)

  const loadOverview = useCallback(async () => {
    if (!client || connection !== 'connected') {
      return
    }
    setLoading(true)
    setError(null)
    try {
      const result = await readMobileLedgerOverview(client)
      setOverview(result.overview)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setLoading(false)
    }
  }, [client, connection])

  useEffect(() => {
    void loadOverview()
  }, [loadOverview])

  const openItem = useCallback(
    async (itemId: string) => {
      if (!client) {
        return
      }
      setSelectedId(itemId)
      setContext(null)
      setLoading(true)
      setError(null)
      setHistoryOpen(false)
      try {
        const result = await readMobileLedgerContext(client, { itemId })
        setContext(result.context)
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : String(caught))
      } finally {
        setLoading(false)
      }
    },
    [client]
  )

  useEffect(() => {
    if (item && client && connection === 'connected' && consumedRouteItem.current !== item) {
      consumedRouteItem.current = item
      void openItem(item)
    }
  }, [client, connection, item, openItem])

  const nodes = useMemo(() => Object.values(overview?.graph.nodes ?? {}), [overview])
  const filtered = useMemo(() => {
    const needle = normalize(query.trim())
    return nodes
      .filter((item) => !item.deleted)
      .filter((item) =>
        filter === 'attention'
          ? item.openAsks > 0 || item.proposals > 0 || item.state === 'proposed'
          : filter === 'active'
            ? !CLOSED_TASK_STATES.has(item.state) && item.state !== 'proposed'
            : filter === 'planned'
              ? !CLOSED_TASK_STATES.has(item.state) && !!(item.plannedStart || item.due)
              : true
      )
      .filter(
        (item) =>
          !needle ||
          normalize(item.searchText ?? `${item.title}\n${item.description ?? ''}`).includes(needle)
      )
      .sort(
        (a, b) =>
          b.openAsks + b.proposals - a.openAsks - a.proposals ||
          (b.lastActivityAt ?? '').localeCompare(a.lastActivityAt ?? '')
      )
  }, [filter, nodes, query])

  if (selectedId && context) {
    return (
      <SafeAreaView style={styles.screen}>
        <MobileTaskGodDetail
          context={context}
          historyOpen={historyOpen}
          setHistoryOpen={setHistoryOpen}
          onBack={() => {
            if (item) {
              consumedRouteItem.current = item
              router.setParams({ item: undefined })
            }
            setSelectedId(null)
            setContext(null)
            setError(null)
          }}
          onOpenItem={(itemId) => void openItem(itemId)}
          onAnswer={async (askId, label) => {
            if (!client) {
              return
            }
            setAnsweringAskId(askId)
            setError(null)
            try {
              await runMobileLedgerAction(client, { type: 'answer', askId, label })
              await openItem(selectedId)
            } catch (caught) {
              setError(caught instanceof Error ? caught.message : String(caught))
            } finally {
              setAnsweringAskId(null)
            }
          }}
          answeringAskId={answeringAskId}
          error={error}
        />
      </SafeAreaView>
    )
  }

  if (selectedId && loading && !context) {
    return (
      <SafeAreaView style={styles.screen}>
        <View style={styles.center}>
          <ActivityIndicator color={colors.textPrimary} />
        </View>
      </SafeAreaView>
    )
  }

  return (
    <SafeAreaView style={styles.screen}>
      <View style={styles.header}>
        <Pressable
          style={styles.iconButton}
          onPress={() => router.back()}
          accessibilityLabel="戻る"
        >
          <ArrowLeft size={22} color={colors.textPrimary} />
        </Pressable>
        <Text style={styles.headerTitle}>タスク</Text>
        <Pressable
          style={styles.iconButton}
          onPress={() => void loadOverview()}
          accessibilityLabel="再読み込み"
        >
          <RefreshCw size={18} color={colors.textSecondary} />
        </Pressable>
      </View>
      <View style={styles.searchWrap}>
        <Search size={18} color={colors.textMuted} />
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder="タスク・プロジェクトを検索"
          placeholderTextColor={colors.textMuted}
          style={styles.searchInput}
        />
      </View>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.filters}
      >
        {FILTERS.map((item) => (
          <Pressable
            key={item.id}
            style={[styles.filter, filter === item.id && styles.filterActive]}
            onPress={() => setFilter(item.id)}
          >
            <Text style={[styles.filterText, filter === item.id && styles.filterTextActive]}>
              {item.label}
            </Text>
          </Pressable>
        ))}
      </ScrollView>
      {connection !== 'connected' || (!overview && loading) ? (
        <View style={styles.center}>
          <ActivityIndicator color={colors.textPrimary} />
        </View>
      ) : error ? (
        <View style={styles.center}>
          <AlertCircle size={24} color={colors.statusRed} />
          <Text style={styles.errorText}>{error}</Text>
        </View>
      ) : overview ? (
        <FlatList
          data={filtered}
          keyExtractor={(item) => item.id}
          ListHeaderComponent={<Text style={styles.count}>{filtered.length}件</Text>}
          renderItem={({ item }) => (
            <WorkRow
              item={item}
              project={overview.projectIds.includes(item.id)}
              childCount={overview.graph.rollup[item.id]?.descendants ?? 0}
              onPress={() => void openItem(item.id)}
            />
          )}
        />
      ) : null}
    </SafeAreaView>
  )
}
