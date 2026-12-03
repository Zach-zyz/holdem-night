import { useState } from 'react';

export function useName() {
  const [name, setNameState] = useState(() => localStorage.getItem('poker.name') || '');
  const setName = (n: string) => {
    setNameState(n);
    localStorage.setItem('poker.name', n);
  };
  return [name, setName] as const;
}
