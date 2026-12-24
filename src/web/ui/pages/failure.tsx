import { Alert } from '../beui/alert.js';
import { ButtonLink } from '../beui/button.js';
import { useLanguage } from '../language.js';

/** Shows fixed text only: request content could be an attack or a secret. */
export function Failure({
  code,
  requestId,
  incident,
}: {
  code: string;
  requestId: string;
  /** The incident to go back to. */
  incident: string | null;
}) {
  const { error: words } = useLanguage().words;
  const messages: Record<string, string> = words.messages;
  return (
    <div className="flex flex-col items-start gap-5">
      <h1 className="font-heading font-semibold text-2xl tracking-tight">
        {words.title}
      </h1>
      <Alert variant="danger" role="alert">
        {messages[code] ?? words.other}
      </Alert>
      <ButtonLink href={incident ? `/incidents/${incident}` : '/'}>
        {incident ? words.toIncident : words.toList}
      </ButtonLink>
      <p className="text-muted-foreground text-xs">
        {`${words.request}: `}
        <bdi>{requestId}</bdi>
      </p>
    </div>
  );
}
