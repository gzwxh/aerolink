import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ColumnDef,
  getCoreRowModel,
  getExpandedRowModel,
  getFacetedRowModel,
  getFacetedUniqueValues,
  getFilteredRowModel,
  getGroupedRowModel,
  getPaginationRowModel,
  getSortedRowModel,
  useReactTable,
  type SortingState,
} from '@tanstack/react-table'
import { AlertCircle, Box, Database } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { ResourceType } from '@/types/api'
import { deleteResource } from '@/lib/api'
import { getResourceMetadata } from '@/lib/resource-catalog'
import {
  DEFAULT_TABLE_EXPORT_FORMATS,
  downloadCsv,
  downloadJson,
  type CsvColumnMeta,
  type CsvExportColumn,
  type TableExportFormat,
} from '@/lib/table-export'
import { useCanAnyNamespace } from '@/hooks/use-can'
import { useCluster } from '@/hooks/use-cluster'
import { useResourceTableData } from '@/hooks/use-resource-table-data'
import { useResourceTableState } from '@/hooks/use-resource-table-state'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { ConfirmFillInput } from '@/components/confirm-fill-input'

import { ErrorMessage } from './error-message'
import { ResourceBatchActionDialog } from './resource-batch-action-dialog'
import {
  ResourceTableToolbar,
  type ResourceTableBatchAction,
  type ResourceTableExportScope,
} from './resource-table-toolbar'
import { ResourceTableView } from './resource-table-view'

export type {
  ResourceTableBatchAction,
  ResourceTableExportScope,
} from './resource-table-toolbar'

/** 批量删除行只需要这两项。 */
interface BatchDeletableResource {
  metadata?: { name?: string; namespace?: string }
}

/**
 * 系统命名空间：kube-* 由 Kubernetes 保留（kube-system / kube-public /
 * kube-node-lease）。批量删除跨命名空间“全选”时它们会被一并选中，
 * 必须先点出来（验收台账 D-159）。
 */
const SYSTEM_NAMESPACE_PATTERN = /^kube-/i

export interface ResourceTableProps<T> {
  resourceName: string
  resourceType?: ResourceType // Optional, used for fetching resources
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  columns: ColumnDef<T, any>[]
  clusterScope?: boolean // If true, don't show namespace selector
  initialNamespace?: string // Optional namespace preset (e.g. from the URL)
  /** 预设搜索词（例如从工作负载页跳来时只显示某一个对象）。 */
  initialSearch?: string
  /** 初始排序（例如命名空间页默认按「项目」列排序展示）。 */
  initialSorting?: SortingState
  onNamespaceChange?: (namespace: string) => void // Notified when the user changes the namespace filter
  searchQueryFilter?: (item: T, query: string) => boolean // Custom filter function
  showCreateButton?: boolean // If true, show create button
  onCreateClick?: () => void // Callback for create button click
  extraToolbars?: React.ReactNode[] // Additional toolbar components
  batchActions?: ResourceTableBatchAction<T>[]
  defaultHiddenColumns?: string[] // Columns to hide by default
  renderRowDetails?: (row: T) => React.ReactNode // Optional full-width details row per item
  alwaysShowBatchActions?: boolean // Keep batch buttons visible (disabled) without a selection
  showBatchDelete?: boolean // Render the built-in batch delete button
  onRowSelectionChange?: (rows: T[]) => void // Notified when the row selection changes
  /**
   * 可选的行分组：按某一列的值把行聚成组，每组前渲染一条全宽的组标题行
   * （例如 /namespaces 按权限绑定名分组）。组行本身不参与勾选，全选
   * 只作用于资源行；分组列可以处于隐藏状态（仅作分组依据）。
   */
  grouping?: {
    columnId: string
    renderGroupHeader: (value: string, rowCount: number) => React.ReactNode
  }
  /**
   * 用于权限校验的资源（默认取解析出的资源
   * 类型）。除非某个命名空间授予了相应 verb，否则创建与批量删除
   * 会被隐藏；传空字符串可完全跳过该控制。
   */
  permissionResource?: string
  /**
   * 外部数据模式：传入后组件不再自行拉取，改用调用方提供的数据
   * （例如详情页里按 labelSelector 监听的 Pod 列表）。监听开关与
   * 命名空间选择器由调用方决定，组件不再渲染。
   */
  data?: T[]
  /** 外部数据模式的加载态。 */
  isLoading?: boolean
  /** 外部数据模式的刷新回调（透传给工具栏的刷新按钮）。 */
  refetch?: () => void
  /**
   * 提供后，工具栏显示「下载」菜单：范围（当前所选 / 全部）× 格式
   * （默认 CSV / JSON / YAML）。CSV 按当前可见列导出表格内容；JSON / YAML
   * 导出行的原始清单（多行打进同一个文件，YAML 用多文档分隔）。行取当前
   * 搜索 / 列过滤后的结果，不受分页限制。`fileName` 不含扩展名，默认用
   * 资源类型名，落盘时自动补上日期。
   *
   * CSV 额外带上分组列（即使被隐藏，否则按命名空间/项目分组的列表会缺
   * 行的归属），`csvColumns` 再追加界面之外的联动列。
   */
  exportData?: {
    fileName?: string
    formats?: TableExportFormat[]
    csvColumns?: CsvExportColumn<T>[]
  }
}

export function ResourceTable<T>(props: ResourceTableProps<T>) {
  const { currentCluster } = useCluster()
  return React.createElement(ResourceTableContent<T>, {
    ...props,
    key: currentCluster || '',
  })
}

function ResourceTableContent<T>({
  resourceName,
  resourceType,
  initialNamespace,
  initialSearch,
  initialSorting,
  onNamespaceChange,
  columns,
  clusterScope = false,
  searchQueryFilter,
  showCreateButton = false,
  onCreateClick,
  extraToolbars = [],
  batchActions = [],
  defaultHiddenColumns = [],
  renderRowDetails,
  alwaysShowBatchActions = false,
  showBatchDelete = true,
  onRowSelectionChange,
  grouping,
  permissionResource,
  data: externalData,
  isLoading: externalIsLoading,
  refetch: externalRefetch,
  exportData,
}: ResourceTableProps<T>) {
  const { t } = useTranslation()
  const {
    sorting,
    setSorting,
    columnFilters,
    setColumnFilters,
    rowSelection,
    setRowSelection,
    deleteDialogOpen,
    setDeleteDialogOpen,
    searchQuery,
    setSearchQuery,
    debouncedSearchQuery,
    columnVisibility,
    setColumnVisibility,
    columnSizing,
    setColumnSizing,
    pagination,
    setPagination,
    refreshInterval,
    setRefreshInterval,
    selectedNamespace,
    effectiveNamespace,
    namespaceReady,
    useSSE,
    handleNamespaceChange,
    handleUseSSEChange,
    handleRefreshIntervalChange,
  } = useResourceTableState({
    resourceName,
    clusterScope,
    defaultHiddenColumns,
    initialNamespace,
    initialSearch,
    initialSorting,
  })

  // 已经通知过父组件的命名空间：初始值由权限解析得出，不是用户点击，
  // 但父组件同样需要知道（同步 URL、按同一个命名空间取辅助数据）。
  const notifiedNamespaceRef = useRef<string | undefined>(undefined)

  // 在内置处理器执行后通知父组件（例如同步 URL）。
  const handleNamespaceChangeWrapper = useCallback(
    (value: string) => {
      notifiedNamespaceRef.current = value
      handleNamespaceChange(value)
      onNamespaceChange?.(value)
    },
    [handleNamespaceChange, onNamespaceChange]
  )

  // 当查询看起来像标签选择器时，把它转给后端 API，
  // 而不是走客户端名称过滤。
  const isLabelSelector = searchQuery.includes('=') || searchQuery.includes(':')
  const effectiveLabelSelector =
    debouncedSearchQuery.includes('=') || debouncedSearchQuery.includes(':')
      ? debouncedSearchQuery.replace(/:\s*/g, '=')
      : undefined
  const selectedNamespaces = useMemo(() => {
    if (!selectedNamespace || selectedNamespace === '_all') return []
    return selectedNamespace.split(',').filter(Boolean)
  }, [selectedNamespace])
  const namespaceDescription =
    selectedNamespace === '_all'
      ? t('resourceTable.allNamespaces')
      : selectedNamespaces.length > 1
        ? t('resourceTable.namespaceCount', {
            count: selectedNamespaces.length,
          })
        : selectedNamespace
          ? t('resourceTable.namespaceScoped', { name: selectedNamespace })
          : ''
  const [batchDeleteConfirm, setBatchDeleteConfirm] = useState('')
  const external = externalData !== undefined
  const {
    resourceType: fetchedResourceType,
    data: fetchedData,
    isLoading: fetchedIsLoading,
    isError: fetchedIsError,
    error: fetchedError,
    refetch: fetchedRefetch,
    isConnected: fetchedIsConnected,
    hasMore: fetchedHasMore,
    isLoadingMore: fetchedIsLoadingMore,
    loadMore: fetchedLoadMore,
  } = useResourceTableData<T>({
    resourceName,
    resourceType,
    namespace: effectiveNamespace,
    useSSE,
    refreshInterval,
    labelSelector: effectiveLabelSelector,
    // 多选命名空间折叠成 `_all` 时把集合交给服务端收窄：分页与逐条鉴权都要
    // 作用在选中范围内，否则靠后的命名空间永远落在分页窗口之外。
    namespaces: selectedNamespaces.length > 1 ? selectedNamespaces : undefined,
    disabled: external || !namespaceReady,
  })
  const resolvedResourceType = (
    external
      ? (resourceType ?? resourceName.toLowerCase())
      : fetchedResourceType
  ) as ResourceType
  const data = external ? externalData : fetchedData
  // 默认命名空间还没解析出来时不要先空转成「无资源」：按加载态展示，
  // 等 /namespaces 回来后直接用有权限的命名空间发请求。
  const isLoading = external
    ? !!externalIsLoading
    : fetchedIsLoading || !namespaceReady
  const isError = external ? false : fetchedIsError
  const error = external ? null : fetchedError
  const refetch = external ? externalRefetch : fetchedRefetch
  const isConnected = external ? false : fetchedIsConnected

  // 初始命名空间是按权限解析出来的，不是用户点击：仍要通知父组件，
  // 列表页据此同步 URL，并按同一个命名空间取辅助数据（如重启次数）。
  useEffect(() => {
    if (clusterScope || external || !namespaceReady || !selectedNamespace) {
      return
    }
    if (!onNamespaceChange) return
    if (notifiedNamespaceRef.current === selectedNamespace) return
    notifiedNamespaceRef.current = selectedNamespace
    onNamespaceChange(selectedNamespace)
  }, [
    clusterScope,
    external,
    namespaceReady,
    onNamespaceChange,
    selectedNamespace,
  ])
  // 创建按钮与批量删除不绑定单个命名空间，因此
  // 遵循"某处已授权"规则。AeroLink 没有其元数据的资源
  // （页面传入了展示名，例如 "Helm Releases"）不做处理。
  const canAnyNamespace = useCanAnyNamespace()
  const permissionTarget =
    permissionResource ??
    (getResourceMetadata(resolvedResourceType)
      ? resolvedResourceType
      : undefined)
  const canCreate =
    !permissionTarget || canAnyNamespace(permissionTarget, 'create')
  const canDelete =
    !permissionTarget || canAnyNamespace(permissionTarget, 'delete')
  const displayResourceName = (() => {
    const resource = getResourceMetadata(resolvedResourceType)
    if (!resource) {
      return resourceName
    }
    if (resource.titleKey) {
      return t(resource.titleKey, {
        defaultValue:
          resource.shortLabel || resource.pluralLabel || resourceName,
      })
    }
    return resource.shortLabel || resource.pluralLabel || resourceName
  })()

  // 分组列 id 的稳定引用。state.grouping 必须引用稳定：TanStack 的分组
  // row model 以它为缓存依赖，若每次渲染都是新数组，模型就会重算，而
  // 重算会触发 autoResetExpanded → onStateChange → setState → 再渲染，
  // 形成每秒近千次的渲染风暴（页面整体卡死）。
  const groupingColumnId = grouping?.columnId
  const groupingState = useMemo(
    () => (groupingColumnId ? [groupingColumnId] : undefined),
    [groupingColumnId]
  )

  // 分组列的取值已经由组标题给出，行内每一行再显示一遍纯属重复。列可见性偏好
  // 存在 localStorage 里、且优先于页面声明的 defaultHiddenColumns，用户一旦把
  // 这一列打开就会永久显示，所以这里按分组依据强制隐藏。
  const effectiveColumnVisibility = useMemo(
    () =>
      groupingColumnId
        ? { ...columnVisibility, [groupingColumnId]: false }
        : columnVisibility,
    [columnVisibility, groupingColumnId]
  )

  // 在展示所有命名空间时加入命名空间列
  const enhancedColumns = useMemo(() => {
    const selectColumn: ColumnDef<T> = {
      id: 'select',
      header: ({ table }) => {
        // 分组模式下页面里混着组标题行：全选只作用于资源行（叶子行）。
        // 否则会把组行也选中——组行的 original 是第一个成员行，批量操作
        // 会重复计数/删除。
        if (grouping) {
          const leafRows = table
            .getRowModel()
            .rows.flatMap((row) => (row.getIsGrouped() ? row.subRows : [row]))
          const allSelected =
            leafRows.length > 0 &&
            leafRows.every((leaf) => leaf.getIsSelected())
          const someSelected = leafRows.some((leaf) => leaf.getIsSelected())
          return (
            <Checkbox
              checked={allSelected || (someSelected && 'indeterminate')}
              onCheckedChange={(value) => {
                const next = { ...table.getState().rowSelection }
                leafRows.forEach((leaf) => {
                  if (value) {
                    next[leaf.id] = true
                  } else {
                    delete next[leaf.id]
                  }
                })
                table.setRowSelection(next)
              }}
              aria-label={t('resourceTable.selectAllRows')}
            />
          )
        }
        return (
          <Checkbox
            checked={
              table.getIsAllPageRowsSelected() ||
              (table.getIsSomePageRowsSelected() && 'indeterminate')
            }
            onCheckedChange={(value) =>
              table.toggleAllPageRowsSelected(!!value)
            }
            aria-label={t('resourceTable.selectAllRows')}
          />
        )
      },
      cell: ({ row }) =>
        grouping && row.getIsGrouped() ? null : (
          <Checkbox
            checked={row.getIsSelected()}
            onCheckedChange={(value) => row.toggleSelected(!!value)}
            aria-label={t('resourceTable.selectRow')}
            // 参照资源管理器：默认隐藏，悬停所在行或已选中时显示
            className="opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 data-[state=checked]:opacity-100"
          />
        ),
      enableSorting: false,
      enableHiding: false,
      // 只有一个复选框（16px + 单元格左 padding 8px），固定布局下贴紧
      // 第一数据列（参照资源管理器：复选框紧跟名称），不占多余列宽。
      size: 26,
    }

    // 分组列同时从齿轮菜单里摘掉：它的显示开关被强制为关（见
    // effectiveColumnVisibility），留着只会多一个点了没反应的勾选项。
    const baseColumns = [selectColumn, ...columns].map((column) =>
      groupingColumnId && (column as { id?: string }).id === groupingColumnId
        ? { ...column, enableHiding: false }
        : column
    )

    // 只有在非集群范围、展示所有命名空间、
    // 且传入的列里还没有命名空间列时，才加入命名空间列
    if (
      !clusterScope &&
      (selectedNamespace === '_all' || selectedNamespaces.length > 1)
    ) {
      // 检查传入的列里是否已有命名空间列
      const hasNamespaceColumn = columns.some((col) => {
        // 检查该列是否访问命名空间数据
        if ('accessorKey' in col && col.accessorKey === 'metadata.namespace') {
          return true
        }
        if ('accessorFn' in col && col.id === 'namespace') {
          return true
        }
        return false
      })

      // 只有在尚不存在时才加入命名空间列
      if (!hasNamespaceColumn) {
        const namespaceColumn = {
          id: 'namespace',
          header: t('resourceTable.namespace'),
          accessorFn: (row: T) => {
            // 尝试从 metadata.namespace 取命名空间
            const metadata = (row as { metadata?: { namespace?: string } })
              ?.metadata
            return metadata?.namespace || '-'
          },
          cell: ({ getValue }: { getValue: () => string }) => (
            // 命名空间名可能比列宽长：截断 + 悬浮看全名，避免压到相邻列。
            <Badge
              variant="outline"
              className="ml-2 max-w-full truncate"
              title={getValue()}
            >
              {getValue()}
            </Badge>
          ),
        }

        // 把命名空间列插到 select 与第一列（通常是名称）之后
        const columnsWithNamespace = [...baseColumns]
        columnsWithNamespace.splice(2, 0, namespaceColumn)
        return columnsWithNamespace
      }
    }
    return baseColumns
  }, [
    columns,
    clusterScope,
    selectedNamespace,
    selectedNamespaces.length,
    grouping,
    groupingColumnId,
    t,
  ])

  const namespaceFilteredData = useMemo(() => {
    if (clusterScope || selectedNamespaces.length <= 1) {
      return data
    }

    return (data as T[] | undefined)?.filter((item) => {
      const namespace = (item as { metadata?: { namespace?: string } })
        ?.metadata?.namespace
      return namespace ? selectedNamespaces.includes(namespace) : false
    })
  }, [clusterScope, data, selectedNamespaces])

  const memoizedData = useMemo(
    () => (namespaceFilteredData ? [...namespaceFilteredData] : []) as T[],
    // 分组列的 accessor 会闭包捕获异步加载的数据（如 /namespaces 的权限绑定
    // 映射）。这类数据到位时只会让 columns 引用变化、data 引用不变，TanStack
    // 的分组 row model 于是不会重算，分组停留在旧值（全「未绑定」）。把
    // columns 纳入依赖并浅拷贝一层，让 data 引用随 columns 一起变化，从而
    // 触发分组重新计算。
    [namespaceFilteredData, columns]
  )

  useEffect(() => {
    if (!useSSE && error && !effectiveLabelSelector) {
      setRefreshInterval(0)
    }
  }, [useSSE, error, effectiveLabelSelector, setRefreshInterval])

  // 使用 TanStack Table 创建表格实例
  const table = useReactTable<T>({
    data: memoizedData,
    columns: enhancedColumns,
    // 固定列宽（配合表格的 table-fixed）：内容长短、排序都不该让列宽跳动。
    // 160px 是普通文本列的基本宽度，宽列（名称、污点/标签等）在列定义里单独给 size。
    defaultColumn: { size: 160, minSize: 80, maxSize: 600 },
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
    getFacetedRowModel: getFacetedRowModel(),
    getFacetedUniqueValues: getFacetedUniqueValues(),
    // expanded 是受控的常量 true；关掉自动重置，避免分组模型重算时
    // 反复触发 onStateChange 形成渲染风暴（见上面 groupingState 的说明）。
    autoResetExpanded: false,
    // 分组模式：行按 groupingState 聚组，组全部展开，分页按组计
    ...(groupingState
      ? {
          getGroupedRowModel: getGroupedRowModel(),
          getExpandedRowModel: getExpandedRowModel(),
        }
      : {}),
    onSortingChange: setSorting,
    onColumnFiltersChange: setColumnFilters,
    onRowSelectionChange: setRowSelection,
    onColumnVisibilityChange: setColumnVisibility,
    // 列宽拖拽：拖动表头右缘实时调宽，持久化见 use-resource-table-state。
    // minSize/maxSize 来自 defaultColumn（80~600px），超出自动截停。
    enableColumnResizing: true,
    columnResizeMode: 'onChange',
    onColumnSizingChange: setColumnSizing,
    getRowId: (row) => {
      const metadata = (
        row as {
          metadata?: { name?: string; namespace?: string; uid?: string }
        }
      )?.metadata
      if (!metadata?.name) {
        return `row-${Math.random()}`
      }
      return (
        metadata.uid ||
        (metadata.namespace
          ? `${metadata.namespace}/${metadata.name}`
          : metadata.name)
      )
    },
    state: {
      sorting,
      columnFilters,
      globalFilter: isLabelSelector ? '' : searchQuery,
      pagination,
      rowSelection,
      columnVisibility: effectiveColumnVisibility,
      columnSizing,
      ...(groupingState
        ? { grouping: groupingState, expanded: true as const }
        : {}),
      // v8 会把分组列强制排到列首，勾选列会被挤到第二位。把勾选列钉在
      // 左侧（state.columnPinning），表头与所有行（含组标题行）的第一个
      // 单元格都是复选框。
      ...(groupingState ? { columnPinning: { left: ['select'] } } : {}),
    },
    onPaginationChange: setPagination,
    // 让 TanStack Table 依据过滤后的数据自动处理分页
    manualPagination: false,
    // 提升过滤性能与一致性
    globalFilterFn: (row, _columnId, value) => {
      if (searchQueryFilter) {
        return searchQueryFilter(row.original as T, String(value).toLowerCase())
      }
      const searchValue = String(value).toLowerCase()

      // 在所有可见列中搜索
      return row.getVisibleCells().some((cell) => {
        const cellValue = String(cell.getValue() || '').toLowerCase()
        return cellValue.includes(searchValue)
      })
    },
    // 加上这个以避免不必要的分页重置
    autoResetPageIndex: false,
    enableRowSelection: true,
  })

  // 把当前选中项暴露给父组件（用于驱动工具栏状态）。
  useEffect(() => {
    onRowSelectionChange?.(
      table.getSelectedRowModel().rows.map((row) => row.original)
    )
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rowSelection])

  // 批量删除的目标：与原先一样取选中行的 original（分组模式下组行的 original
  // 指向首个成员行）。只在渲染确认弹窗时用到，量也很小，直接每渲染算一次。
  const batchDeleteTargets = table
    .getSelectedRowModel()
    .rows.map((row) => row.original) as unknown as BatchDeletableResource[]
  // 选中项里落在系统命名空间的部分。“全选”跨命名空间时，kube-system 这类
  // 里的对象会被一并选中（验收台账 D-159），先把它们点出来再让人确认。
  const batchSystemNamespaces = [
    ...new Set(
      batchDeleteTargets
        .map((item) => item?.metadata?.namespace)
        .filter((namespace): namespace is string =>
          Boolean(namespace && SYSTEM_NAMESPACE_PATTERN.test(namespace))
        )
    ),
  ].sort()
  const handleBatchDeleteComplete = useCallback(() => {
    setRowSelection({})
    if (!useSSE) {
      refetch?.()
    }
  }, [refetch, setRowSelection, useSSE])
  // 导出就是「表格展示的内容」：只用可见列（隐藏列、勾选列、操作列都不导出），
  // display 列需由列 meta 的 csvValue 提供取值；分组列是例外——它承载行所属
  // 的命名空间/项目，界面上由组标题展示，导出时即使被隐藏也要补在最前面。
  // CSV 与 JSON 共用这份行列数据（JSON 以列标题为 key），范围取所选或筛选 +
  // 排序后的全量叶子行（getPrePaginationRowModel 不含分页）。
  const handleExport = useCallback(
    (scope: ResourceTableExportScope, format: TableExportFormat) => {
      // 分组模式下行里混着组标题行（original 指向组内第一行，展开后的叶子行
      // 紧跟在它后面），导出只保留实际资源行。getPrePaginationRowModel 含
      // 全部过滤 + 排序后的行，翻页不影响导出范围。
      const sourceRows =
        scope === 'selected'
          ? table.getSelectedRowModel().rows
          : table
              .getPrePaginationRowModel()
              .rows.filter((row) => !row.getIsGrouped())
      // 没有可导出的行时不落一个空文件（按钮已置灰，这里兜底）。
      if (sourceRows.length === 0) {
        return
      }

      const now = new Date()
      const stamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
      const baseName = `${exportData?.fileName || resolvedResourceType}-${stamp}${scope === 'selected' ? '-selected' : ''}`

      const visibleColumns = table
        .getVisibleLeafColumns()
        .map((column) => ({
          column,
          meta: column.columnDef.meta as CsvColumnMeta<T> | undefined,
        }))
        .filter(({ column, meta }) => column.accessorFn || meta?.csvValue)
      const groupingColumn = grouping
        ? table.getColumn(grouping.columnId)
        : undefined
      const exportColumns =
        groupingColumn &&
        !visibleColumns.some(({ column }) => column.id === groupingColumn.id)
          ? [
              {
                column: groupingColumn,
                meta: groupingColumn.columnDef.meta as
                  CsvColumnMeta<T> | undefined,
              },
              ...visibleColumns,
            ]
          : visibleColumns
      const extraColumns = exportData?.csvColumns ?? []

      const headers = [
        ...exportColumns.map(({ column }) => {
          const header = column.columnDef.header
          return typeof header === 'string' ? header : column.id
        }),
        ...extraColumns.map((column) => column.header),
      ]
      const rows = sourceRows.map((row) => [
        ...exportColumns.map(({ column, meta }) =>
          meta?.csvValue ? meta.csvValue(row.original) : row.getValue(column.id)
        ),
        ...extraColumns.map((column) => column.value(row.original)),
      ])
      if (format === 'json') {
        downloadJson(baseName, headers, rows)
        return
      }
      downloadCsv(baseName, headers, rows)
    },
    [table, exportData, resolvedResourceType, grouping]
  )

  // 计算总行数与过滤后的行数
  const totalRowCount = useMemo(
    () => (namespaceFilteredData as T[] | undefined)?.length || 0,
    [namespaceFilteredData]
  )
  const filteredRowCount = useMemo(() => {
    if (!namespaceFilteredData || (namespaceFilteredData as T[]).length === 0)
      return 0
    // 过滤条件变化时强制重新计算
    void searchQuery // Ensure dependency is used
    void columnFilters // Ensure dependency is used
    return table.getFilteredRowModel().rows.length
  }, [table, namespaceFilteredData, searchQuery, columnFilters])

  // 检查是否存在生效中的过滤条件
  const hasActiveFilters = useMemo(() => {
    return Boolean(searchQuery) || columnFilters.length > 0
  }, [searchQuery, columnFilters])

  // 依据条件渲染空状态
  const renderEmptyState = () => {
    // 只有在尚无数据时才显示加载状态
    if (
      isLoading &&
      (!namespaceFilteredData || (namespaceFilteredData as T[]).length === 0)
    ) {
      return (
        <div className="h-72 flex flex-col items-center justify-center">
          <div className="mb-4 bg-muted/30 p-6 rounded-full">
            <Database className="h-12 w-12 text-muted-foreground animate-pulse" />
          </div>
          <h3 className="text-lg font-medium mb-1">
            {t('resourceTable.loadingResource', {
              resource: displayResourceName,
            })}
          </h3>
          <p className="text-muted-foreground">
            {!clusterScope && namespaceDescription
              ? t('resourceTable.retrievingDataFrom', {
                  scope: namespaceDescription,
                })
              : t('resourceTable.retrievingData')}
          </p>
        </div>
      )
    }

    // 追加 / 刷新失败时已加载的数据仍在：错误改用表格上方的横幅提示，
    // 不整页替换——一次网络抖动不该把能用的列表变成错误页。
    if (
      isError &&
      (!namespaceFilteredData || (namespaceFilteredData as T[]).length === 0)
    ) {
      return (
        <ErrorMessage
          resourceName={displayResourceName}
          error={error}
          // 外部数据模式下 isError 恒为 false，这里不会走到 undefined。
          refetch={refetch ?? (() => {})}
        />
      )
    }

    if (namespaceFilteredData && (namespaceFilteredData as T[]).length === 0) {
      return (
        <div className="h-72 flex flex-col items-center justify-center">
          <div className="mb-4 bg-muted/30 p-6 rounded-full">
            <Box className="h-12 w-12 text-muted-foreground" />
          </div>
          <h3 className="text-lg font-medium mb-1">
            {t('resourceTable.emptyTitle', { resource: displayResourceName })}
          </h3>
          <p className="text-muted-foreground">
            {searchQuery
              ? isLabelSelector
                ? t('resourceTable.emptyLabelSelector', {
                    resource: displayResourceName,
                    query: searchQuery,
                  })
                : t('resourceTable.emptySearch', { query: searchQuery })
              : clusterScope
                ? t('resourceTable.emptyCluster', {
                    resource: displayResourceName,
                  })
                : t('resourceTable.emptyNamespace', {
                    resource: displayResourceName,
                    namespace: namespaceDescription,
                  })}
          </p>
          {searchQuery && (
            <Button
              variant="outline"
              className="mt-4"
              onClick={() => setSearchQuery('')}
            >
              {t('resourceTable.clearSearch')}
            </Button>
          )}
        </div>
      )
    }

    return null
  }

  const emptyState = renderEmptyState()

  return (
    <div className="flex flex-col gap-3">
      <ResourceTableToolbar
        table={table}
        resourceName={displayResourceName}
        // 外部数据模式的监听由调用方负责，隐藏「监听」开关
        //（resourceType 是它唯一的显示条件）。
        resourceType={external ? undefined : resolvedResourceType}
        clusterScope={clusterScope}
        extraToolbars={extraToolbars}
        showCreateButton={showCreateButton && canCreate}
        onCreateClick={onCreateClick}
        searchQuery={searchQuery}
        setSearchQuery={setSearchQuery}
        selectedNamespace={selectedNamespace}
        handleNamespaceChange={handleNamespaceChangeWrapper}
        useSSE={useSSE}
        isConnected={isConnected}
        refreshInterval={refreshInterval}
        onUseSSEChange={handleUseSSEChange}
        onRefreshIntervalChange={handleRefreshIntervalChange}
        onRefresh={refetch}
        selectedRowCount={table.getSelectedRowModel().rows.length}
        onOpenDeleteDialog={() => setDeleteDialogOpen(true)}
        batchActions={batchActions}
        alwaysShowBatchActions={alwaysShowBatchActions}
        showBatchDelete={showBatchDelete && canDelete}
        onExport={exportData ? handleExport : undefined}
        exportFormats={
          exportData?.formats && exportData.formats.length > 0
            ? exportData.formats
            : DEFAULT_TABLE_EXPORT_FORMATS
        }
        exportableRowCount={filteredRowCount}
      />

      {isError && totalRowCount > 0 ? (
        <Alert
          variant="destructive"
          className="flex items-center justify-between gap-3 py-2.5"
        >
          <AlertDescription className="flex items-center gap-2">
            <AlertCircle className="size-4 shrink-0" />
            {t('resourceTable.partialDataError')}
          </AlertDescription>
          <Button variant="outline" size="sm" onClick={() => refetch?.()}>
            {t('common.actions.retry')}
          </Button>
        </Alert>
      ) : null}

      <ResourceTableView
        table={table}
        columnCount={enhancedColumns.length}
        isLoading={isLoading}
        data={namespaceFilteredData as T[] | undefined}
        fitViewportHeight={true}
        emptyState={emptyState}
        hasActiveFilters={hasActiveFilters}
        filteredRowCount={filteredRowCount}
        totalRowCount={totalRowCount}
        searchQuery={searchQuery}
        pagination={pagination}
        setPagination={setPagination}
        grouping={grouping}
        renderRowDetails={renderRowDetails}
        // 「全部命名空间」分批加载：还有未取回的条目时，表尾给出「加载更多」。
        hasMore={external ? false : fetchedHasMore}
        isLoadingMore={fetchedIsLoadingMore}
        onLoadMore={external ? undefined : fetchedLoadMore}
      />

      {/* 批量删除：复用三个工作负载列表批量操作已在用的对话框——它会列出
          namespace/name、把失败逐条呈现并在有失败时不关窗。原先这里是手写的
          Dialog：只报个数、失败被 Promise.allSettled 吞掉（验收台账 D-159）。 */}
      <ResourceBatchActionDialog
        open={deleteDialogOpen}
        onOpenChange={(next) => {
          if (!next) setBatchDeleteConfirm('')
          setDeleteDialogOpen(next)
        }}
        resources={batchDeleteTargets}
        title={t('resourceTable.confirmDeletion')}
        description={t('resourceTable.confirmDeletionMessage', {
          count: batchDeleteTargets.length,
          resourceName: displayResourceName,
        })}
        actionLabel={t('common.actions.delete')}
        onExecute={(resource) => {
          const name = resource.metadata?.name
          if (!name) return Promise.resolve()
          return deleteResource(
            resolvedResourceType,
            name,
            resource.metadata?.namespace
          )
        }}
        onComplete={handleBatchDeleteComplete}
        destructive
        confirmDisabled={
          batchDeleteConfirm !== String(batchDeleteTargets.length)
        }
        options={() => (
          <div className="space-y-3">
            {batchSystemNamespaces.length > 0 ? (
              <Alert variant="destructive">
                <AlertDescription>
                  {t('resourceTable.batchDeleteSystemNamespaceWarning', {
                    namespaces: batchSystemNamespaces.join('、'),
                  })}
                </AlertDescription>
              </Alert>
            ) : null}
            <div className="space-y-2">
              <Label htmlFor="batch-delete-confirm">
                {t('resourceTable.batchDeleteTypeCount', {
                  count: batchDeleteTargets.length,
                })}
              </Label>
              <ConfirmFillInput
                id="batch-delete-confirm"
                value={batchDeleteConfirm}
                onChange={setBatchDeleteConfirm}
                fillValue={String(batchDeleteTargets.length)}
                fillLabel={t('deleteConfirmation.fillConfirmName', '一键输入')}
                placeholder={String(batchDeleteTargets.length)}
              />
            </div>
          </div>
        )}
      />
    </div>
  )
}
