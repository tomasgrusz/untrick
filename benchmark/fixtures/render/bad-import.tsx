import { useState } from "react";
import confetti from "canvas-confetti";

export default function Page() {
  const [n] = useState(0);
  confetti();
  return <p>{n}</p>;
}
