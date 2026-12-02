import type {ReactNode} from 'react';
import Head from '@docusaurus/Head';
import useBaseUrl from '@docusaurus/useBaseUrl';
import BrowserOnly from '@docusaurus/BrowserOnly';

/** Full-screen walkthrough, built and hosted with the landing and docs. */
export default function Demo(): ReactNode {
  const shell = useBaseUrl('/demo-assets/shell.htm');
  return <>
    <Head><title>Try Staple</title><meta name="description" content="Try Staple with a guided, interactive agent walkthrough in a fictional workspace." /></Head>
    <BrowserOnly>{() => <iframe title="Try Staple guided walkthrough" src={shell + window.location.search} style={{position: 'fixed', inset: 0, width: '100%', height: '100%', border: 0}} />}</BrowserOnly>
  </>;
}
