import { ActivityIndicator, Pressable, ScrollView, Text, View } from 'react-native'
import { AlertCircle, ArrowLeft, ChevronDown, ChevronRight } from 'lucide-react-native'
import type { LedgerContext, LedgerContextItem } from '../../../src/shared/orchimera/ledger-types'
import { colors } from '../theme/hub-theme'
import { styles } from './mobile-taskgod-styles'

export const TASK_STATE_LABEL: Record<string, string> = {
  proposed: '提案',
  open: '未着手',
  active: '進行中',
  waiting: '確認待ち',
  done: '完了',
  cancelled: '中止',
  rejected: '却下'
}
export const CLOSED_TASK_STATES = new Set(['done', 'cancelled', 'rejected'])

function RelationBlock({
  title,
  items,
  onOpenItem
}: {
  title: string
  items: LedgerContextItem[]
  onOpenItem: (itemId: string) => void
}) {
  return (
    <View style={styles.relationBlock}>
      <Text style={styles.sectionLabel}>{title}</Text>
      {items.length ? (
        items.map((item) => (
          <Pressable
            key={item.id}
            style={styles.relationRow}
            onPress={() => onOpenItem(item.id)}
            accessibilityRole="button"
            accessibilityLabel={`${title}：${item.title}`}
          >
            <Text style={styles.relationText}>{item.title}</Text>
            <ChevronRight size={15} color={colors.textMuted} />
          </Pressable>
        ))
      ) : (
        <Text style={styles.muted}>なし</Text>
      )}
    </View>
  )
}

export function MobileTaskGodDetail({
  context,
  historyOpen,
  setHistoryOpen,
  onBack,
  onOpenItem,
  onAnswer,
  answeringAskId,
  error
}: {
  context: LedgerContext
  historyOpen: boolean
  setHistoryOpen: (open: boolean) => void
  onBack: () => void
  onOpenItem: (itemId: string) => void
  onAnswer: (askId: string, label: string) => Promise<void>
  answeringAskId: string | null
  error: string | null
}) {
  const focus = context.items.find((item) => item.id === context.focusItemId) ?? context.items[0]
  if (!focus) {
    return <Text style={styles.muted}>この仕事を読み込めませんでした。</Text>
  }
  const byId = new Map(context.items.map((item) => [item.id, item]))
  const linked = (ids: string[]) => ids.flatMap((id) => (byId.get(id) ? [byId.get(id)!] : []))
  const children = linked(focus.childIds)
  const openAsk = focus.asks.find((ask) => !ask.answer)
  return (
    <ScrollView style={styles.detail} contentContainerStyle={styles.detailContent}>
      <Pressable style={styles.backToList} onPress={onBack} accessibilityRole="button">
        <ArrowLeft size={17} color={colors.textPrimary} />
        <Text style={styles.backText}>一覧</Text>
      </Pressable>
      <View style={styles.statePill}>
        <Text style={styles.stateText}>{TASK_STATE_LABEL[focus.state] ?? focus.state}</Text>
      </View>
      <Text style={styles.detailTitle}>{focus.title}</Text>
      {focus.outcome ? <Text style={styles.outcome}>完了条件：{focus.outcome}</Text> : null}
      {focus.description ? <Text style={styles.description}>{focus.description}</Text> : null}
      {error ? (
        <View style={styles.inlineError} accessibilityRole="alert">
          <AlertCircle size={18} color={colors.statusRed} />
          <Text style={styles.errorText}>{error}</Text>
        </View>
      ) : null}
      {openAsk ? (
        <View style={styles.askCard}>
          <Text style={styles.sectionLabel}>あなたの確認待ち</Text>
          <Text style={styles.askQuestion}>{openAsk.question}</Text>
          <View style={styles.optionLine}>
            {openAsk.options.map((option) => (
              <Pressable
                key={option.label}
                disabled={answeringAskId !== null}
                style={[
                  styles.optionButton,
                  option.recommended && styles.optionRecommended,
                  answeringAskId !== null && styles.optionDisabled
                ]}
                onPress={() => void onAnswer(openAsk.id, option.label)}
              >
                {answeringAskId === openAsk.id ? (
                  <ActivityIndicator size="small" color={colors.textPrimary} />
                ) : (
                  <Text style={styles.optionText}>{option.label}</Text>
                )}
              </Pressable>
            ))}
          </View>
        </View>
      ) : null}
      <View style={styles.relations}>
        <RelationBlock title="上位の目的" items={linked(focus.parentIds)} onOpenItem={onOpenItem} />
        <RelationBlock
          title="先に必要"
          items={linked(focus.dependencyIds)}
          onOpenItem={onOpenItem}
        />
        <RelationBlock title="この後" items={linked(focus.dependentIds)} onOpenItem={onOpenItem} />
      </View>
      <View style={styles.section}>
        <View style={styles.sectionHeader}>
          <Text style={styles.sectionTitle}>この仕事の内訳</Text>
          <Text style={styles.meta}>
            {children.filter((item) => CLOSED_TASK_STATES.has(item.state)).length}/{children.length}{' '}
            完了
          </Text>
        </View>
        {children.length ? (
          children.map((item) => (
            <Pressable
              key={item.id}
              style={styles.childRow}
              onPress={() => onOpenItem(item.id)}
              accessibilityRole="button"
              accessibilityLabel={`内訳：${item.title}`}
            >
              <Text style={styles.childTitle}>{item.title}</Text>
              <Text style={styles.meta}>{TASK_STATE_LABEL[item.state] ?? item.state}</Text>
              <ChevronRight size={15} color={colors.textMuted} />
            </Pressable>
          ))
        ) : (
          <Text style={styles.muted}>独立した子タスクはありません。</Text>
        )}
      </View>
      <Pressable style={styles.historyToggle} onPress={() => setHistoryOpen(!historyOpen)}>
        <Text style={styles.sectionTitle}>実行履歴・成果物</Text>
        <View style={styles.metaLine}>
          <Text style={styles.meta}>{focus.executions.length}回</Text>
          <ChevronDown size={16} color={colors.textMuted} />
        </View>
      </Pressable>
      {historyOpen ? (
        <View style={styles.section}>
          {focus.executions.length ? (
            focus.executions.toReversed().map((run) => (
              <View key={run.id} style={styles.runRow}>
                <Text style={styles.runState}>
                  {run.state === 'succeeded' ? '実行終了' : run.state}
                </Text>
                <Text style={styles.meta}>{run.runKind}</Text>
                {run.summary ? <Text style={styles.description}>{run.summary}</Text> : null}
              </View>
            ))
          ) : (
            <Text style={styles.muted}>記録された実行はありません。</Text>
          )}
        </View>
      ) : null}
    </ScrollView>
  )
}
