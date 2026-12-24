import { Eye, EyeOff } from 'lucide-react';
import { useState } from 'react';
import { Alert } from '../beui/alert.js';
import { Button } from '../beui/button.js';
import { Input } from '../beui/input.js';
import { useLanguage } from '../language.js';

export function Login({ csrf, failed }: { csrf: string; failed: boolean }) {
  const { login: words } = useLanguage().words;
  const [shown, setShown] = useState(false);
  const Icon = shown ? EyeOff : Eye;
  return (
    <form method="post" action="/session" className="flex flex-col gap-5">
      <h1 className="font-heading font-semibold text-2xl tracking-tight">
        {words.title}
      </h1>
      {failed && (
        <Alert variant="danger" role="alert">
          {words.failed}
        </Alert>
      )}
      <input type="hidden" name="csrf" value={csrf} />
      <Input
        label={words.user}
        name="login"
        dir="ltr"
        autoComplete="username"
        required
        autoFocus
      />
      <Input
        label={words.password}
        name="password"
        type={shown ? 'text' : 'password'}
        dir="ltr"
        autoComplete="current-password"
        required
        end={
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={shown ? words.hide : words.show}
            onClick={() => setShown(!shown)}
          >
            <Icon aria-hidden className="size-4" />
          </Button>
        }
      />
      <Button className="mt-1 h-11">{words.submit}</Button>
    </form>
  );
}
