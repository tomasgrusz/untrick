export default function Page(): JSX.Element {
  const data: { items: string[] } | undefined = undefined;
  return <ul>{data!.items.map((i) => <li key={i}>{i}</li>)}</ul>;
}
