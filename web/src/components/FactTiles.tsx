export default function FactTiles({ facts }: { facts: Array<[string, string | number]> }) {
  return <dl className="overviewFacts">{facts.map(([label, value]) => <div className="overviewFact" key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
}
