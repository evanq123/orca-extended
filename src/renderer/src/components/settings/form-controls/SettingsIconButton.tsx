import { Loader2, type LucideIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

export function SettingsIconButton({
  icon: Icon,
  label,
  disabled,
  pending,
  destructive,
  onClick
}: {
  icon: LucideIcon
  label: string
  disabled?: boolean
  pending?: boolean
  destructive?: boolean
  onClick: () => void
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          size="icon-toolbar"
          variant="ghost-inset"
          aria-label={label}
          disabled={disabled || pending}
          aria-busy={pending || undefined}
          onClick={onClick}
        >
          {pending ? (
            <Loader2 className="size-4 animate-spin" aria-hidden />
          ) : (
            <Icon
              aria-hidden="true"
              className={destructive ? 'text-destructive' : 'text-muted-foreground'}
            />
          )}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}
