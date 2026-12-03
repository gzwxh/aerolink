import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'

interface ConfirmFillInputProps {
  id: string
  value: string
  onChange: (value: string) => void
  /** 「一键输入」填入的值：要确认的资源名或对象数量。 */
  fillValue: string
  /** 按钮文案（已由调用方 i18n）。 */
  fillLabel: string
  placeholder?: string
  disabled?: boolean
}

/**
 * 删除确认输入框：右侧带「一键输入」，点一下自动填入要求抄写的名称/数量。
 * 所有「删除前要求用户输入确认」的弹窗统一用它，避免各处手写按钮与布局。
 */
export function ConfirmFillInput({
  id,
  value,
  onChange,
  fillValue,
  fillLabel,
  placeholder,
  disabled,
}: ConfirmFillInputProps) {
  return (
    <div className="flex items-center gap-2">
      <Input
        id={id}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        autoComplete="off"
        disabled={disabled}
        // 占位符显示的是待抄写的完整名称/数量，比默认更淡一些，
        // 避免误看成已经填好的内容（旁边还有「一键输入」可以直接填）。
        className="min-w-0 flex-1 placeholder:text-muted-foreground/50"
      />
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="h-9 shrink-0"
        disabled={disabled}
        onClick={() => onChange(fillValue)}
      >
        {fillLabel}
      </Button>
    </div>
  )
}
