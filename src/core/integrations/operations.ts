import { createHash } from "node:crypto";
import { z } from "zod";
import type { WorkspaceStore } from "../store.js";
import { StapleError } from "../types.js";
import type { ConnectionHealthSnapshot, ConnectionState, ContainerKind, DetectedConnection, ExternalContainer, ExternalItem, ExternalPage, ResolvedExternalItem, IntegrationAdapter } from "./contracts.js";
import { AzureDevOpsApiAdapter, discoverAzureDevOps, listAzureDevOpsOrganizations, type AzureDevOpsIdentity, type AzureDevOpsOrganization } from "./azure-devops-api.js";
import { canonicalAzureDevOpsUrl, isServices, isWorkItemUrl, placeNameOf, placeProblem, servesUrl, SERVICES_HOST } from "./azure-devops-url.js";
import { createGhRunner, type GhRunner } from "./gh-process.js";
import { GitHubCliAdapter, parseGhAuthStatus } from "./github-cli.js";
import { HEALTH_POLL_INTERVAL_SECONDS, healthFromError, isConnectionFailure, missingSnapshot, processCaches, snapshot, type ProbeCache } from "./health.js";
import { IntegrationConnections, type ProviderConnection } from "./connections.js";
import { PluginProviders } from "../plugins/provider-adapter.js";
import type { PluginProviderConnection } from "../plugins/provider-connections.js";
import { providerIdSchema } from "../plugins/ids.js";
import { pluginTargetKey, readPluginMapping, writePluginMapping, type PluginTarget } from "../plugins/provider-mapping.js";
import { contains, targetFilter, mappedTargets, present, resolveScope, storedMapping, TargetNames, writeMapping, type MappingTarget, type SearchScope, type WorkspaceHandle } from "./mapping.js";
import { MAPPING_LIMIT, targetKey, type StoredTarget } from "./mapping-format.js";
import { ExternalWork } from "./external-work.js";
import { ClickUpApiAdapter, discoverClickUp, type ClickUpIdentity } from "./clickup-api.js";
import { checkLinearIdentity, discoverLinear, LinearApiAdapter, type LinearIdentity } from "./linear-api.js";
import { checkMondayIdentity, discoverMonday, MondayApiAdapter, type MondayIdentity } from "./monday-api.js";
import { checkJiraIdentity, discoverJira, JiraApiAdapter, jiraSite, type JiraIdentity } from "./jira-api.js";
import { EXTERNAL_UNLINKED_EVENT, externalResourceId, type ExternalResource } from "./link-store.js";
import { insertEvent } from "../event-log.js";
import { IntegrationReader } from "./provider.js";
import { discoverPullRequests, DISCOVERY_ACTOR, type DiscoveryReport } from "./pr-discovery.js";

export const INTEGRATION_READ_ACTIONS = ["connections","health","containers","search","resolve","list","preview","counts","mapping","organizations"] as const;
export const INTEGRATION_WRITE_ACTIONS = ["link","create","unlink","refresh","stack","share","map","unmap","discover"] as const;
export const INTEGRATION_CONFIG_ACTIONS = ["configure","remove"] as const;
const MAX_SEARCH_CURSOR = 8192;
export const integrationCommandSchema = z.object({
  action:z.enum([...INTEGRATION_READ_ACTIONS,...INTEGRATION_WRITE_ACTIONS,...INTEGRATION_CONFIG_ACTIONS]),
  providerId:z.union([z.enum(["github","linear","azure_devops","clickup","monday","jira"]),
    z.string().refine(id => providerIdSchema.safeParse(id).success, "Use a plugin provider id.")]).optional(),
  config:z.record(z.union([z.string(),z.number(),z.boolean()])).optional(),set:z.array(z.string()).optional(),label:z.string().max(128).optional(),
  organization:z.string().max(64).optional(),scopeId:z.string().max(128).optional(),credentialEnv:z.string().max(128).optional(),key:z.string().max(128).optional(),
  connectionId:z.string().max(80).optional(),host:z.string().max(255).optional(),account:z.string().max(128).optional(),email:z.string().max(254).optional(),
  url:z.string().max(8192).optional(),resourceId:z.string().max(128).optional(),ref:z.string().max(512).optional(),
  text:z.string().max(2048).optional(),kind:z.enum(["issue","pull_request"]).optional(),containerId:z.string().max(512).optional(),cursor:z.string().max(MAX_SEARCH_CURSOR).optional(),
  confirmed:z.boolean().optional(),force:z.boolean().optional(),allWorkspaces:z.boolean().optional(),containerKind:z.enum(["repository","team","project","space","list","board"]).optional(),
  targetKey:z.string().max(300).optional(),containerKey:z.string().max(300).optional(),additionalWork:z.boolean().optional(),requestKey:z.string().max(512).optional(),title:z.string().max(8192).optional(),
  parentResourceId:z.string().max(128).nullable().optional(),position:z.number().int().nonnegative().safe().optional(),enabled:z.boolean().optional(),actor:z.string().max(512).optional(),
}).strict();
export type IntegrationCommand = z.infer<typeof integrationCommandSchema>;
type Connection = ProviderConnection | PluginProviderConnection;
export type AdapterFactory = (connection:ProviderConnection)=>IntegrationAdapter;
const DEFAULT_FACTORIES: ReadonlyMap<string,AdapterFactory> = new Map<string,AdapterFactory>([
  ["github:cli",c=> { if(c.providerId!=="github") throw new StapleError("validation","Expected a GitHub connection"); return new GitHubCliAdapter(c); }],
  ["linear:api",c=> { if(c.providerId!=="linear") throw new StapleError("validation","Expected a Linear connection"); return new LinearApiAdapter(c); }],
  ["azure_devops:api",c=> { if(c.providerId!=="azure_devops") throw new StapleError("validation","Expected an Azure DevOps connection"); return new AzureDevOpsApiAdapter(c); }],
  ["clickup:api",c=> { if(c.providerId!=="clickup") throw new StapleError("validation","Expected a ClickUp connection"); return new ClickUpApiAdapter(c); }],
  ["monday:api",c=> { if(c.providerId!=="monday") throw new StapleError("validation","Expected a monday.com connection"); return new MondayApiAdapter(c); }],
  ["jira:api",c=> { if(c.providerId!=="jira") throw new StapleError("validation","Expected a Jira connection"); return new JiraApiAdapter(c); }],
]);
/** What each provider's connection lists and maps; the first is what an unqualified request means. */
const CONTAINER_KINDS:Record<ProviderConnection["providerId"],ContainerKind[]>={github:["repository"],linear:["team","project"],azure_devops:["project"],clickup:["space","list"],monday:["board"],jira:["project"]};

const DETECTION_RUNNER=createGhRunner({timeoutMs:10_000});

/** One boundary for terminal, agents and browser. Search reads never create work or persist source bodies. */
export class IntegrationOperations {
  readonly connections: IntegrationConnections;
  private readonly caches: { health: ProbeCache<ConnectionHealthSnapshot>; detection: ProbeCache<Array<{host:string;login:string}>> };
  /** The connection a live read in the current command used, so its failure can update health. */
  private used: Connection | null = null;
  private readonly plugins: PluginProviders;
  private readonly names: TargetNames;
  constructor(private readonly workspaceStore:WorkspaceStore|null, private readonly options:{home?:string;factories?:ReadonlyMap<string,AdapterFactory>;liveReadsAvailable?:boolean;
    gh?:GhRunner;caches?:{health:ProbeCache<ConnectionHealthSnapshot>;detection:ProbeCache<Array<{host:string;login:string}>>};
    /** Reads which user and organization an Azure DevOps token belongs to, when configure is not told. */
    discoverAzureDevOps?:(organization:string,credentialEnv:string,host:string)=>Promise<AzureDevOpsIdentity>;
    /** Lists the Azure DevOps organizations (or Server collections) a token can reach, for the connection form. */
    listAzureDevOpsOrganizations?:(credentialEnv:string,host:string)=>Promise<AzureDevOpsOrganization[]>;
    /** Every workspace on this machine, for All workspaces and for unmapped workspaces. Defaults to this one. */
    workspaces?:()=>WorkspaceHandle[];
    /** Reads which ClickUp user a token belongs to and that it sees the workspace, for configure to bind. */
    discoverClickUp?:(scopeId:string,credentialEnv:string)=>Promise<ClickUpIdentity>;
    /** Reads which monday.com user, account and address a token belongs to, for configure to bind. */
    discoverMonday?:(credentialEnv:string)=>Promise<MondayIdentity>;
    /** Reads a Jira site's cloud id and which Atlassian account a token belongs to, for configure to bind. */
    discoverJira?:(site:string,email:string,credentialEnv:string)=>Promise<JiraIdentity>;
    /** Reads which Linear user and organization an API key belongs to, for configure to bind. */
    discoverLinear?:(credentialEnv:string)=>Promise<LinearIdentity>}={}) {
    this.connections = new IntegrationConnections(options.home);
    this.plugins = new PluginProviders(options.home);
    this.names = new TargetNames(`${this.connections.directory}/names`);
    this.caches = options.caches ?? processCaches;
  }
  /**
   * The key says whose it is: the person names its variable and Staple reads the user and
   * organization once. Ids the caller gives are checked against the key, never trusted. A
   * refusal carries the health state and action the saved connection would show.
   */
  private async configureLinear(c:IntegrationCommand):Promise<ProviderConnection> {
    const credentialEnv=need(c.credentialEnv,"credential environment variable name");
    if (c.connectionId!==undefined && !/^[A-Za-z0-9_-]{1,80}$/.test(c.connectionId)) throw new StapleError("validation","Use a connection id of letters, digits, - and _");
    const typed={account:linearUuid(c.account,"Linear user id"),scopeId:linearUuid(c.scopeId,"Linear organization id")};
    // Editing a connection checks the key against the user and organization it was made with; new ids rebind it.
    const edited=c.connectionId===undefined ? undefined : this.connections.resolve(c.connectionId);
    const expected=edited?.providerId==="linear" && !typed.account && !typed.scopeId ? {account:edited.account,scopeId:edited.scopeId} : typed;
    if (this.options.liveReadsAvailable===false) throw new StapleError("unavailable","Cached-only session. Connect Linear on the machine running Staple.");
    const candidate={id:edited?.id ?? c.connectionId ?? "linear",providerId:"linear" as const,mode:"api" as const,host:"linear.app" as const,account:expected.account ?? "",scopeId:expected.scopeId ?? "",credentialEnv};
    try {
      const found=await (this.options.discoverLinear ?? discoverLinear)(credentialEnv);
      checkLinearIdentity({viewer:{id:found.account,...(found.login ? {name:found.login} : {})},organization:{id:found.scopeId}},expected,credentialEnv);
      // Without an id, the same user, organization and variable update the binding they already have.
      const same=c.connectionId===undefined ? this.connections.list().find(x=>x.providerId==="linear" && x.account===found.account && x.scopeId===found.scopeId && x.credentialEnv===credentialEnv) : undefined;
      const saved=this.connections.save({...candidate,id:edited?.id ?? c.connectionId ?? same?.id,account:found.account,scopeId:found.scopeId});
      // The key just answered: a failure health remembered for this binding is out of date.
      this.caches.health.expire(this.healthKey(saved));
      return saved;
    } catch (error) {
      if (!(error instanceof StapleError) || error.code==="validation") throw error;
      const refused=snapshot(candidate,healthFromError(error),new Date());
      throw new StapleError(error.code,error.message,{...error.detail,state:refused.state,action:refused.action});
    }
  }
  /**
   * The token says whose it is, as for Linear: the person names its variable and Staple reads the
   * user, the account and its address. Ids the caller gives are checks, never trusted.
   */
  private async configureMonday(c:IntegrationCommand):Promise<ProviderConnection> {
    const credentialEnv=need(c.credentialEnv,"credential environment variable name");
    if (c.connectionId!==undefined && !/^[A-Za-z0-9_-]{1,80}$/.test(c.connectionId)) throw new StapleError("validation","Use a connection id of letters, digits, - and _");
    const typed={account:c.account?.trim() || undefined,scopeId:c.scopeId?.trim() || undefined};
    for (const [value,label] of [[typed.account,"monday.com user id"],[typed.scopeId,"monday.com account id"]] as const) {
      if (value!==undefined && !/^[1-9][0-9]{0,19}$/.test(value)) throw new StapleError("validation",`The ${label} is a number; leave it out to read it from the API token`);
    }
    // Editing a connection checks the token against the user and account it was made with; new ids rebind it.
    const edited=c.connectionId===undefined ? undefined : this.connections.resolve(c.connectionId);
    const expected=edited?.providerId==="monday" && !typed.account && !typed.scopeId ? {account:edited.account,scopeId:edited.scopeId} : typed;
    if (this.options.liveReadsAvailable===false) throw new StapleError("unavailable","Cached-only session. Connect monday.com on the machine running Staple.");
    // Only health's wording reads this before the token has named the real address.
    const candidate={id:edited?.id ?? c.connectionId ?? "monday",providerId:"monday" as const,mode:"api" as const,host:edited?.providerId==="monday" ? edited.host : "account.monday.com",
      account:expected.account ?? "",scopeId:expected.scopeId ?? "",credentialEnv};
    try {
      const found=await (this.options.discoverMonday ?? discoverMonday)(credentialEnv);
      checkMondayIdentity(found,expected,credentialEnv);
      // Without an id, the same user, account and variable update the binding they already have.
      const same=c.connectionId===undefined ? this.connections.list().find(x=>x.providerId==="monday" && x.account===found.account && x.scopeId===found.scopeId && x.credentialEnv===credentialEnv) : undefined;
      const saved=this.connections.save({...candidate,id:edited?.id ?? c.connectionId ?? same?.id,host:found.host,account:found.account,scopeId:found.scopeId});
      // The token just answered: a failure health remembered for this binding is out of date.
      this.caches.health.expire(this.healthKey(saved));
      return saved;
    } catch (error) {
      if (!(error instanceof StapleError) || error.code==="validation") throw error;
      const refused=snapshot(candidate,healthFromError(error),new Date());
      throw new StapleError(error.code,error.message,{...error.detail,state:refused.state,action:refused.action});
    }
  }
  /**
   * The person names the site, the account's email and the token's variable; Staple reads the
   * site's cloud id and the token's account. Ids the caller gives are checks, never trusted.
   */
  private async configureJira(c:IntegrationCommand):Promise<ProviderConnection> {
    const credentialEnv=need(c.credentialEnv,"credential environment variable name");
    if (c.connectionId!==undefined && !/^[A-Za-z0-9_-]{1,80}$/.test(c.connectionId)) throw new StapleError("validation","Use a connection id of letters, digits, - and _");
    const edited=c.connectionId===undefined ? undefined : this.connections.resolve(c.connectionId);
    const previous=edited?.providerId==="jira" ? edited : undefined;
    const host=c.host?.trim() ? jiraSite(c.host) : previous?.host ?? need(undefined,"Jira site, like acme.atlassian.net");
    const email=c.email?.trim() || previous?.email || need(undefined,"email address of the Atlassian account");
    const typed={account:c.account?.trim() || undefined,scopeId:c.scopeId?.trim().toLowerCase() || undefined};
    // Editing a connection checks the token against the account and site it was made with; new ids rebind it.
    const expected=previous && !typed.account && !typed.scopeId ? {account:previous.account,scopeId:previous.scopeId} : typed;
    if (this.options.liveReadsAvailable===false) throw new StapleError("unavailable","Cached-only session. Connect Jira on the machine running Staple.");
    // Only health's wording reads this before the site and token have answered.
    const candidate={id:edited?.id ?? c.connectionId ?? "jira",providerId:"jira" as const,mode:"api" as const,host,email,
      account:expected.account ?? "",scopeId:expected.scopeId ?? "",credentialEnv};
    try {
      const found=await (this.options.discoverJira ?? discoverJira)(host,email,credentialEnv);
      checkJiraIdentity(found,expected,credentialEnv);
      // Without an id, the same site, account and variable update the binding they already have.
      const same=c.connectionId===undefined ? this.connections.list().find(x=>x.providerId==="jira" && x.scopeId===found.scopeId && x.account===found.account && x.credentialEnv===credentialEnv) : undefined;
      const saved=this.connections.save({...candidate,id:edited?.id ?? c.connectionId ?? same?.id,host:found.host,account:found.account,scopeId:found.scopeId,
        ...(found.route==="site" ? {route:"site" as const} : {})});
      // The token just answered: a failure health remembered for this binding is out of date.
      this.caches.health.expire(this.healthKey(saved));
      return saved;
    } catch (error) {
      if (!(error instanceof StapleError) || error.code==="validation") throw error;
      const refused=snapshot(candidate,healthFromError(error),new Date());
      throw new StapleError(error.code,error.message,{...error.detail,state:refused.state,action:refused.action});
    }
  }
  /** Connections, health and containers belong to the computer; everything else needs a workspace. */
  private get store():WorkspaceStore {
    if (!this.workspaceStore) throw new StapleError("validation","This integration operation needs a workspace; pass --ws or run it inside one");
    return this.workspaceStore;
  }
  private workspaces():WorkspaceHandle[] {
    return this.options.workspaces?.() ?? [{slug:this.store.slug,store:this.store}];
  }
  private scope(c:IntegrationCommand):SearchScope {
    return resolveScope({slug:this.store.slug,store:this.store},this.workspaces(),c.allWorkspaces===true,this.connections.list(),this.names,
      c.action==="discover" ? undefined : this.plugins.forMapping(c.connectionId));
  }
  private connection(id:string) {
    return id.startsWith("plugin.") ? this.plugins.connections.resolve(id) : this.connections.resolve(id);
  }
  private mapped() {
    return {workspace:this.store.slug, targets:mappedTargets(this.store,this.connections.list(),this.names,this.plugins.forMapping())};
  }
  reader(connectionId:string):IntegrationReader {
    const config=this.connection(connectionId);
    if (!config) throw new StapleError("not_found","Configure this provider connection on the machine running Staple");
    this.used=config;
    return this.readerFor(config);
  }
  private readerFor(config:Connection):IntegrationReader {
    if (this.options.liveReadsAvailable===false) throw new StapleError("unavailable","Cached-only session. Live provider reads require a connection on the machine running Staple.");
    if ("pluginId" in config) return this.plugins.reader(config);
    const factory=(this.options.factories ?? DEFAULT_FACTORIES).get(`${config.providerId}:${config.mode}`);
    if (!factory) throw new StapleError("unavailable","This provider connection mode is not installed");
    return new IntegrationReader(factory(config));
  }
  /** One binding: the exact connection settings, shared by every workspace on this machine. */
  private healthKey(config:Connection):string {
    return "pluginId" in config ? JSON.stringify([this.plugins.home,config.id]) : JSON.stringify(config);
  }
  private async probe(config:Connection):Promise<ConnectionHealthSnapshot> {
    try { return snapshot(config,await this.readerFor(config).validate(),new Date()); }
    catch (error) { if (error instanceof StapleError) return snapshot(config,healthFromError(error),new Date()); throw error; }
  }
  private async health(connectionId:string|undefined,force:boolean):Promise<ConnectionHealthSnapshot[]> {
    const all:Connection[]=[...this.connections.list(),...this.plugins.connections.list().connections];
    const one=connectionId===undefined ? null : this.connection(connectionId);
    if (connectionId!==undefined && !one) return [missingSnapshot(connectionId,new Date())];
    return Promise.all(all.filter(c=>one===null || c.id===one.id)
      .map(c=>{
        if ("pluginId" in c) {
          const status=this.plugins.status(c);
          if (!status.available) {
            this.caches.health.delete(this.healthKey(c));
            return snapshot(c,{state:status.code==="auth" ? "unauthenticated":"unavailable",message:status.reason},new Date(),status.command);
          }
        }
        return this.caches.health.check(this.healthKey(c),()=>this.probe(c),force);
      }));
  }
  /** Accounts gh is already signed in to on this machine. A missing or failing gh detects nothing. */
  private async detect(connections:ProviderConnection[]):Promise<DetectedConnection[]> {
    if (this.options.liveReadsAvailable===false) return [];
    const run=this.options.gh ?? DETECTION_RUNNER;
    const accounts=await this.caches.detection.check("gh",async()=> {
      try { return parseGhAuthStatus(await run({kind:"auth-status"})); }
      catch (error) { if (error instanceof StapleError) return []; throw error; }
    });
    return accounts.map(a=>({providerId:"github" as const,host:a.host,login:a.login,
      configuredConnectionId:connections.find(c=>c.providerId==="github" && c.host===a.host && c.account.toLowerCase()===a.login.toLowerCase())?.id ?? null}));
  }
  private select(c:IntegrationCommand, host:string,providerId?:string,scopeId?:string,href?:string):string {
    if (c.connectionId) return c.connectionId;
    // Several Azure DevOps organizations share one host; a pasted address names its own.
    const choices=this.connections.list().filter(x=>x.host===host && (!providerId || x.providerId===providerId) && (x.providerId==="github" || !scopeId || x.scopeId===scopeId)
      && (x.providerId!=="azure_devops" || !href || servesUrl(x,href)));
    if (!choices.length) {
      const plugins=this.plugins.connections.list().connections.filter(x=>x.host===host && (!providerId || x.providerId===providerId) && (!scopeId || x.scopeId===scopeId));
      if (plugins.length===1) return plugins[0]!.id;
      if (plugins.length>1) {
        const available=plugins.filter(p=>this.plugins.status(p).available);
        if (available.length===1) return available[0]!.id;
        throw new StapleError("unavailable","Choose which plugin connection to use. Run staple integrations connections.");
      }
      if (providerId?.includes("/")) throw new StapleError("unavailable","Connect this provider. Run staple integrations connections.");
    }
    if (!choices.length && href && (isServices(host) || isWorkItemUrl(href))) {
      const place=placeNameOf(href) ?? host;
      throw new StapleError("unavailable",`No Azure DevOps connection on this computer reads ${place}. Add a connection for ${place} in Settings > Integrations.`);
    }
    if (!choices.length && /\.atlassian\.net$/.test(host)) throw new StapleError("unavailable",`No Jira connection on this computer reads ${host}. Connect that site in Settings > Integrations.`);
    if (!choices.length && /\.monday\.com$/.test(host)) throw new StapleError("unavailable",`No monday.com connection on this computer reads ${host}. Connect that account in Settings > Integrations.`);
    if (choices.length!==1) throw new StapleError("unavailable",choices.length ? "Choose which provider connection to use" : "Cached-only session. Configure a connection for live reads in Settings > Integrations.");
    return choices[0]!.id;
  }
  /** A live-resolved source must lie inside the request's scope; cached resources never are refused. */
  private async source(c:IntegrationCommand):Promise<ExternalResource|ExternalItem|ResolvedExternalItem> {
    const item=await this.resolveSource(c);
    if ("id" in item) return item;
    const scope=this.scope(c);
    if (scope.mode==="none" || scope.targets.some(t=>contains(t,item))) return item;
    // A ClickUp item knows its space only by id; name it for the person when a connection can.
    const [target]=await this.named([item.ref.providerId.includes("/")
      ? this.pluginOutsideTarget(item,c) : outsideTarget(item,this.connections.list())]);
    const names=scope.targets.map(t=>t.name ?? t.key).join(", ");
    throw new StapleError("validation",`${item.key} is outside ${scope.mode==="workspace" ? `this workspace's mapping` : "the mapped sources"} (${names}). Map ${target!.name ?? target!.key} first.`,
      {reason:"outside_scope",target});
  }
  private pluginOutsideTarget(item:ResolvedExternalItem,c:IntegrationCommand):MappingTarget {
    const {providerId,host,scopeId,containerId}=item.ref;
    const connectionId=this.select(c,host,providerId,scopeId);
    const connection=this.plugins.connections.resolve(connectionId);
    if (!connection) throw new StapleError("not_found","Run staple integrations connections to choose a provider.");
    const provider=this.plugins.provider(connection);
    const target={providerId,host,scopeId,containerId,kind:provider.containerKind};
    return {...target,key:pluginTargetKey(target),name:null,url:null,connectionId,label:provider.label};
  }
  private async resolveSource(c:IntegrationCommand):Promise<ExternalResource|ExternalItem|ResolvedExternalItem> {
    if (c.resourceId) return storedSource(this.store.externalLinks().resource(c.resourceId));
    if (c.key) {
      const reader=this.reader(need(c.connectionId,"connection"));
      const resolved=await reader.resolve({key:c.key,containerId:need(c.containerId,"container")});
      if(!resolved) throw new StapleError("not_found","No accessible issue was found for this identifier");
      return reader.read(resolved.ref);
    }
    const url=need(c.url,"source URL");
    let parsed:URL;
    // An older <organization>.visualstudio.com address is read, cached and linked as its dev.azure.com one.
    const explicitPlugin=c.connectionId?.startsWith("plugin.") || c.providerId?.includes("/");
    try { parsed=new URL(explicitPlugin ? url : canonicalAzureDevOpsUrl(url) ?? url); } catch { throw new StapleError("validation","Use an exact HTTPS issue or PR URL"); }
    if (parsed.protocol!=="https:" || parsed.username || parsed.password) throw new StapleError("validation","Use an HTTPS source URL without credentials");
    parsed.hash="";
    // A cached plugin URL cannot implicitly select that plugin on a host
    // served by a built-in. Explicit requests and offline caches still work.
    const preferBuiltin=!c.providerId && !c.connectionId && this.options.liveReadsAvailable!==false &&
      this.connections.list().some(x=>x.host===parsed.host && (x.providerId!=="azure_devops" || servesUrl(x,parsed.href)));
    const cached=this.store.db.prepare(`SELECT id FROM external_resources WHERE url=?
      AND (? IS NULL OR provider_id=?) AND (?=0 OR instr(provider_id,'/')=0) LIMIT 2`)
      .all(parsed.href,c.providerId ?? null,c.providerId ?? null,Number(preferBuiltin)) as Array<{id:string}>;
    // A pasted cached URL remains usable without a machine connection.
    if(cached.length>1 && !c.connectionId) throw new StapleError("conflict","Several scoped resources use this URL. Choose a resource or connection explicitly.");
    if (cached.length===1 && !c.connectionId) return storedSource(this.store.externalLinks().resource(cached[0]!.id));
    if (parsed.host==="app.clickup.com" && !explicitPlugin && this.connections.list().some(x=>x.providerId==="clickup"))
      return this.clickupSource(c,parsed);
    const reader=this.reader(this.select(c,parsed.host,c.providerId,undefined,parsed.href));
    const resolved=await reader.resolve({url:parsed.href});
    if (!resolved) throw new StapleError("not_found","No accessible issue or PR was found at this URL");
    return resolved.ref.kind==="pull_request" && !reader.capabilities.readPullRequests ? resolved:reader.read(resolved.ref);
  }
  /**
   * A ClickUp task URL may name no workspace, and this computer may have several ClickUp connections:
   * the one the URL names, else the one asked for and then the others, until one can read the task.
   */
  private async clickupSource(c:IntegrationCommand,url:URL):Promise<ExternalItem> {
    const named=/^\/t\/([0-9]+)\//.exec(url.pathname)?.[1];
    const clickup=this.connections.list().filter(x=>x.providerId==="clickup" && (!named || x.scopeId===named));
    const asked=c.connectionId ? this.connections.resolve(c.connectionId) : null;
    const order=asked?.providerId==="clickup" && (!named || asked.scopeId===named) ? [asked,...clickup.filter(x=>x.id!==asked.id)] : clickup;
    if (!order.length) throw new StapleError("unavailable","Cached-only session. Configure a connection for live reads in Settings > Integrations.");
    let elsewhere:StapleError|null=null;
    for (const connection of order) {
      const reader=this.reader(connection.id);
      try {
        const resolved=await reader.resolve({url:url.href});
        if (resolved) return reader.read(resolved.ref);
      } catch (error) {
        if (!(error instanceof StapleError && error.detail?.reason==="other_workspace")) throw error;
        elsewhere=error;
      }
    }
    // Every connection could see the task but none is for its workspace: say so, not "not found".
    throw elsewhere ?? new StapleError("not_found","No ClickUp workspace connected here has a task at this URL");
  }
  counts():Record<string,{issues:number;pullRequests:number}> {
    const rows=this.store.db.prepare(`SELECT l.issue_id,r.kind,COUNT(*) AS n FROM external_links l
      JOIN external_resources r ON r.id=l.resource_id GROUP BY l.issue_id,r.kind`).all() as Array<{issue_id:string;kind:string;n:number}>;
    const result:Record<string,{issues:number;pullRequests:number}>={};
    for(const row of rows) {
      const entry=result[row.issue_id] ??= {issues:0,pullRequests:0};
      if(row.kind==="issue") entry.issues=row.n; else entry.pullRequests=row.n;
    }
    return result;
  }
  async execute(raw:unknown):Promise<unknown> {
    this.used=null;
    try {
      const result=await this.run(raw);
      // A live read through the connection succeeded, so a cached failure is out of date.
      if (this.used && this.caches.health.peek(this.healthKey(this.used))?.state!=="ready") this.caches.health.delete(this.healthKey(this.used));
      return result;
    } catch (error) {
      if (this.used && isConnectionFailure(error)) this.caches.health.record(this.healthKey(this.used),snapshot(this.used,healthFromError(error),new Date()));
      throw error;
    }
  }
  private async run(raw:unknown):Promise<unknown> {
    const parsed=integrationCommandSchema.safeParse(raw);
    if(!parsed.success) throw new StapleError("validation", "Invalid integration command: " + parsed.error.issues.map(i=>`${i.path.join(".") || "command"}: ${i.message}`).join("; "));
    const c=parsed.data;
    const actor=()=>need(c.actor,"actor");
    switch(c.action) {
      case "connections": {
        const connections=this.connections.list();
        const {pluginConnections,...catalog}=this.plugins.list(this.workspaceStore);
        return {...catalog,pluginConnections:pluginConnections.map(connection=>({...connection,
          health:connection.available ? this.caches.health.peek(this.healthKey(connection)) : null})),
          connections:connections.map(connection=>({...connection,health:this.caches.health.peek(this.healthKey(connection))})),
          detected:await this.detect(connections),pollIntervalSeconds:HEALTH_POLL_INTERVAL_SECONDS,
          execution:this.options.liveReadsAvailable===false ? "cached_only":"local",counts:this.workspaceStore ? this.counts():{}};
      }
      case "configure":
        if (c.providerId?.includes("/")) {
          if (this.options.liveReadsAvailable===false) throw new StapleError("unavailable","Connect the plugin on the machine running Staple.");
          const saved=await this.plugins.configure(c.providerId,c);
          this.caches.health.delete(this.healthKey(saved));
          return saved;
        }
        if (c.config || c.set || c.label) throw new StapleError("validation","Choose a plugin provider for these fields.");
        if(c.providerId === "azure_devops") {
          const credentialEnv=need(c.credentialEnv,"credential environment variable name");
          // Services by default; an Azure DevOps Server host otherwise. An older <organization>.visualstudio.com host is that Services organization.
          const legacy=/^([a-z0-9-]+)\.visualstudio\.com$/.exec(c.host?.trim().toLowerCase() ?? "");
          const host=legacy ? SERVICES_HOST : c.host?.trim().toLowerCase() || SERVICES_HOST;
          const organization=c.organization?.trim() || legacy?.[1] || need(undefined,isServices(host) ? "Azure DevOps organization name" : "Azure DevOps Server collection");
          const problem=placeProblem({host,organization});
          if (problem) throw new StapleError("validation",problem);
          if (this.options.liveReadsAvailable===false && !(c.account && c.scopeId)) throw new StapleError("unavailable","Cached-only session. Connect Azure DevOps on the machine running Staple.");
          // Binding by GUID needs one read with the token, unless the caller already knows both ids.
          const bound=c.account && c.scopeId ? {account:c.account,scopeId:c.scopeId}
            : await (this.options.discoverAzureDevOps ?? ((o,e,h)=>discoverAzureDevOps(o,e,{},h)))(organization,credentialEnv,host);
          // An id the caller expects is a check, never a hint to drop: refuse a token that answers for someone else.
          if (c.scopeId && c.scopeId.toLowerCase()!==bound.scopeId.toLowerCase()) throw new StapleError("forbidden",`The token in ${credentialEnv} answers for a different Azure DevOps organization than ${organization}.`);
          if (c.account && c.account.toLowerCase()!==bound.account.toLowerCase()) throw new StapleError("auth",`The token in ${credentialEnv} belongs to a different Azure DevOps user than the one expected.`,{reason:"account_mismatch"});
          return this.connections.save({id:c.connectionId,providerId:"azure_devops",mode:"api",host,organization,account:bound.account,scopeId:bound.scopeId,credentialEnv});
        }
        if(c.providerId === "linear") return this.configureLinear(c);
        if(c.providerId === "monday") return this.configureMonday(c);
        if(c.providerId === "jira") return this.configureJira(c);
        if(c.providerId === "clickup") {
          const scopeId=need(c.scopeId,"ClickUp workspace id"),credentialEnv=need(c.credentialEnv,"credential environment variable name");
          if (this.options.liveReadsAvailable===false) throw new StapleError("unavailable","Cached-only session. Connect ClickUp on the machine running Staple.");
          // The token says whose it is; the person never types a ClickUp user id.
          const found=await (this.options.discoverClickUp ?? discoverClickUp)(scopeId,credentialEnv);
          if (c.account && c.account!==found.account) throw new StapleError("auth",`The token in ${credentialEnv} belongs to ${found.login ?? "a different ClickUp user"}, not the user this connection expects.`,{reason:"account_mismatch",...(found.login ? {login:found.login} : {})});
          return this.connections.save({id:c.connectionId,providerId:"clickup",mode:"api",host:"app.clickup.com",account:found.account,scopeId,credentialEnv});
        }
        return this.connections.save({id:c.connectionId,providerId:"github",mode:"cli",host:need(c.host,"GitHub host").toLowerCase(),account:need(c.account,"expected gh account")});
      case "remove": {
        const id=need(c.connectionId,"connection");
        if (id.startsWith("plugin.")) this.plugins.connections.remove(id);
        else this.connections.remove(id);
        return {removed:true};
      }
      case "organizations": {
        if (c.providerId!=="azure_devops") throw new StapleError("validation","Only Azure DevOps lists organizations");
        if (this.options.liveReadsAvailable===false) throw new StapleError("unavailable","Cached-only session. Connect Azure DevOps on the machine running Staple.");
        const host=c.host?.trim().toLowerCase() || SERVICES_HOST;
        const list=this.options.listAzureDevOpsOrganizations ?? ((e,h)=>listAzureDevOpsOrganizations(e,{},h));
        return {host,organizations:await list(need(c.credentialEnv,"credential environment variable name"),host)};
      }
      case "health": return {health:await this.health(c.connectionId,c.force===true),pollIntervalSeconds:HEALTH_POLL_INTERVAL_SECONDS};
      case "containers": return this.containers(c);
      case "mapping": {
        const connections=this.connections.list();
        const plugins=this.plugins.forMapping();
        if (c.allWorkspaces) {
          const listed=this.workspaces().map(w=>({workspace:w.slug,targets:mappedTargets(w.store,connections,this.names,plugins)}));
          // Each target is named once, however many workspaces map it.
          const union=new Map<string,MappingTarget>();
          for (const t of listed.flatMap(w=>w.targets)) if (!union.get(t.key)?.name) union.set(t.key,t);
          const named=new Map((await this.named([...union.values()])).map(t=>[t.key,t]));
          const workspaces=listed.map(w=>({workspace:w.workspace,targets:w.targets.map(t=>t.name ? t : {...t,name:named.get(t.key)!.name,url:named.get(t.key)!.url})}));
          return {workspaces,targets:[...named.values()]};
        }
        return {workspace:this.store.slug,targets:await this.named(mappedTargets(this.store,connections,this.names,plugins))};
      }
      case "map": {
        const connection=this.connection(need(c.connectionId,"connection"));
        if (!connection) throw new StapleError("not_found","Configure this provider connection on the machine running Staple");
        const kind=this.kind(connection,c.containerKind);
        const container=await this.reader(connection.id).readContainer(need(c.containerId,"container"),kind);
        if (!container) throw new StapleError("not_found","That source is not accessible through this connection");
        if ("pluginId" in connection) {
          const target=this.pluginTarget(connection,kind,container);
          const current=readPluginMapping(this.store).targets.filter(t=>pluginTargetKey(t)!==pluginTargetKey(target));
          writePluginMapping(this.store,[...current,target],actor());
          return this.mapped();
        }
        const target=storedTarget(connection,kind,container);
        const current=storedMapping(this.store,this.names).filter(t=>targetKey(t)!==targetKey(target));
        if (current.length>=MAPPING_LIMIT) throw new StapleError("validation",`A workspace maps at most ${MAPPING_LIMIT} sources`);
        writeMapping(this.store,[...current,target],actor());
        this.names.set(targetKey(target),{name:container.name,url:container.url});
        return this.mapped();
      }
      case "unmap": {
        const key=need(c.targetKey,"mapped target key");
        if (key.startsWith("plugin:")) {
          const current=readPluginMapping(this.store).targets;
          const kept=current.filter(t=>pluginTargetKey(t)!==key);
          if (kept.length===current.length) throw new StapleError("not_found","This workspace does not map that target");
          writePluginMapping(this.store,kept,actor());
          return this.mapped();
        }
        const current=storedMapping(this.store,this.names);
        if (!current.some(t=>targetKey(t)===key)) throw new StapleError("not_found","This workspace does not map that target");
        writeMapping(this.store,current.filter(t=>targetKey(t)!==key),actor());
        return this.mapped();
      }
      case "counts": return this.counts();
      case "list": return this.store.externalLinks().list(need(c.ref,"local ticket"));
      case "resolve": return this.source(c);
      case "preview": { const item=await this.source(c); return {item,...new ExternalWork(this.store).preview(item)}; }
      case "search": {
        const text=c.text?.trim() ?? "";
        const kind=c.kind ?? "issue";
        const local=this.store.listIssues({includeResolved:true}).filter(i=>`${i.identifier} ${i.title}`.toLowerCase().includes(text.toLowerCase())).slice(0,50);
        const rows=this.store.db.prepare(`SELECT r.id FROM external_resources r LEFT JOIN external_private_cache p ON p.resource_id=r.id WHERE r.kind=? AND
          (instr(lower(COALESCE(CASE WHEN p.fetched_at IS NOT NULL AND (r.fetched_at IS NULL OR p.fetched_at>=r.fetched_at) THEN p.title ELSE r.title END,'')),lower(?))>0 OR instr(lower(r.display_key),lower(?))>0) LIMIT 50`).all(kind,text,text) as Array<{id:string}>;
        const cached=rows.map(r=>this.decorate(this.store.externalLinks().resource(r.id)));
        const scope=this.scope(c);
        const live=this.options.liveReadsAvailable!==false;
        const result=live ? await this.searchTargets(c,scope,kind,text) : {remote:[],nextCursor:null,failures:[]};
        return {local,counts:this.counts(),cached,...result,scope,execution:live ? "local":"cached_only"};
      }
      case "link": return new ExternalWork(this.store).adopt(need(c.ref,"local ticket"),await this.source(c),c.confirmed===true,actor());
      case "create": {
        const item=await this.source(c);
        if (!("title" in item) || item.title===null || item.fetchedAt===null) throw new StapleError("unavailable","Read source context before creating local work");
        return new ExternalWork(this.store).create(item as ExternalItem,{requestKey:need(c.requestKey,"retry request key"),actor:actor(),additionalWork:c.additionalWork,title:c.title});
      }
      case "unlink": {
        const resourceId=need(c.resourceId,"resource");
        // Recorded so discovery never links this pull request to this ticket again by itself.
        this.store.externalLinks().unlink(need(c.ref,"local ticket"),resourceId,actor(),
          issueId=>insertEvent(this.store.db,{kind:EXTERNAL_UNLINKED_EVENT,issueId,actor:actor(),payload:{resourceId}}));
        return {unlinked:true};
      }
      case "refresh": {
        const held=this.store.externalLinks().resource(need(c.resourceId,"resource"));
        const item=await this.reader(this.select(c,held.ref.host,held.ref.providerId,held.ref.scopeId)).read(held.ref);
        return this.store.externalLinks().remember(item,actor());
      }
      case "share": {
        if(c.enabled===undefined) throw new StapleError("validation","Choose whether to share source context");
        return this.store.externalLinks().shareContext(need(c.resourceId,"resource"),c.enabled,actor());
      }
      case "discover": return this.discover(c);
      case "stack": {
        if(c.parentResourceId===undefined || c.position===undefined) throw new StapleError("validation","Choose a PR parent or null and an order");
        return this.store.externalLinks().setStack(need(c.ref,"local ticket"),need(c.resourceId,"resource"),{parentResourceId:c.parentResourceId,position:c.position},actor());
      }
    }
  }
  /**
   * Find the pull requests opened for each open ticket's branch (or `ref`'s) in the repositories
   * mapped to this workspace, link them, and read the tickets' live linked pull requests again.
   * A connection that is not working finds nothing and is reported, never thrown.
   */
  async discover(c:Pick<IntegrationCommand,"ref"|"actor">):Promise<DiscoveryReport> {
    const live=this.options.liveReadsAvailable!==false;
    const scope=live ? this.scope({action:"discover"}) : null;
    const report=await discoverPullRequests({
      store:this.store,
      targets:scope?.mode==="workspace" ? scope.targets : [],
      connection:id=>this.connections.resolve(id),
      reader:config=>this.readerFor(config),
      health:config=>this.caches.health.peek(this.healthKey(config)),
      recordFailure:(config,health)=>this.caches.health.record(this.healthKey(config),health),
      recordSuccess:config=>{ if (this.caches.health.peek(this.healthKey(config))?.state!=="ready") this.caches.health.delete(this.healthKey(config)); },
      actor:c.actor?.trim() || DISCOVERY_ACTOR,
    },c.ref ? [c.ref] : undefined);
    if (!live && report.tickets.length) report.note="Cached-only session. Finding pull requests needs a connection on the machine running Staple.";
    return report;
  }
  /** One page across every target in scope, each through the connection that serves it. A failed source is data. */
  private async searchTargets(c:IntegrationCommand,scope:SearchScope,kind:"issue"|"pull_request",text:string) {
    const selected=c.connectionId ? this.connection(c.connectionId) : null;
    const narrowed=scope.targets.filter(t=>(kind==="issue" || t.providerId==="github")
      && (!c.providerId?.includes("/") || t.providerId===c.providerId)
      && (!c.containerKey || t.key===c.containerKey) && (!c.containerId || t.containerId===c.containerId)
      && (!c.connectionId || t.connectionId===selected?.id));
    if ((c.containerKey || c.containerId) && !narrowed.length) throw new StapleError("validation","That source is not in this search's scope");
    const binding=JSON.stringify([kind,text,narrowed.map(t=>t.key)]);
    const parts=decodeCursor(c.cursor,binding);
    const pending=narrowed.filter(t=>!parts || parts[t.key]);
    const remote:Array<ReturnType<IntegrationOperations["decorate"]>&{targetKey:string}>=[];
    const next:Record<string,string>={};
    const failures:Array<{connectionId:string|null;targetKeys:string[];state:ConnectionState;message:string;action:string|null;retryAfterSeconds?:number}>=[];
    const fail=(connectionId:string|null,key:string,state:ConnectionState,message:string,action:string|null,retryAfterSeconds?:number|null)=>{
      const seen=failures.find(f=>f.connectionId===connectionId && f.state===state);
      if (seen) seen.targetKeys.push(key); else failures.push({connectionId,targetKeys:[key],state,message,action,...(retryAfterSeconds ? {retryAfterSeconds} : {})});
    };
    const readers=new Map<string,IntegrationReader>();
    const pages=await mapBounded(pending,4,async target=>{
      const connection=target.connectionId ? this.connection(target.connectionId) : null;
      if (!connection) {
        fail(null,target.key,"not_found",`No connection on this computer reads ${target.host}.`,
          target.providerId.includes("/") ? "Run staple integrations connections." : "Add a connection for it in Settings > Integrations.");
        return null;
      }
      try {
        if ("pluginId" in connection) this.kind(connection,target.kind);
        const reader=readers.get(connection.id) ?? this.readerFor(connection);
        readers.set(connection.id,reader);
        const page:ExternalPage<ExternalItem>=await reader.search(kind,{text,cursor:parts?.[target.key],
          ...targetFilter(target)});
        if (this.caches.health.peek(this.healthKey(connection))?.state!=="ready") this.caches.health.delete(this.healthKey(connection));
        return {target,page};
      } catch (error) {
        if (!(error instanceof StapleError)) throw error;
        const health=snapshot(connection,healthFromError(error),new Date());
        if (isConnectionFailure(error)) this.caches.health.record(this.healthKey(connection),health);
        fail(connection.id,target.key,health.state,health.message ?? error.message,
          typeof error.detail?.action==="string" ? error.detail.action : health.action,
          "pluginId" in connection ? health.retryAfterSeconds : undefined);
        return null;
      }
    });
    for (const result of pages) {
      if (!result) continue;
      for (const item of result.page.items) remote.push({...this.decorate(item),targetKey:result.target.key});
      if (result.page.nextCursor && !result.target.providerId.includes("/")) next[result.target.key]=result.page.nextCursor;
    }
    // A provider cursor can fit its wire limit but overflow the shared command
    // once encoded with other targets. Keep every usable page and continuation.
    for (const result of pages) {
      if (!result?.page.nextCursor || !result.target.providerId.includes("/")) continue;
      const { key, connectionId }=result.target;
      next[key]=result.page.nextCursor;
      if (encodeCursor(binding,next).length>MAX_SEARCH_CURSOR) {
        delete next[key];
        fail(connectionId,key,"unavailable","The combined search cursor is too large.","Search this source separately.");
      }
    }
    return {remote,nextCursor:Object.keys(next).length ? encodeCursor(binding,next) : null,failures};
  }
  private kind(connection:Connection,requested?:ContainerKind):ContainerKind {
    if (!("pluginId" in connection)) return containerKind(connection,requested);
    const {containerKind:kind}=this.plugins.provider(connection);
    if (requested && requested!==kind) throw new StapleError("validation",`This provider maps only ${kind} containers.`);
    return kind;
  }
  private pluginTarget(c:PluginProviderConnection,kind:ContainerKind,container:ExternalContainer):PluginTarget {
    return {providerId:c.providerId,host:c.host,scopeId:c.scopeId,kind,containerId:container.id,
      name:container.name,url:container.url,label:this.plugins.provider(c).label};
  }
  /** Containers to map: repositories or teams, or Linear projects; `text` filters by name across pages. */
  private async containers(c:IntegrationCommand) {
    const connection=this.connection(need(c.connectionId,"connection"));
    if (!connection) throw new StapleError("not_found","Configure this provider connection on the machine running Staple");
    const reader=this.reader(connection.id);
    const kind=this.kind(connection,c.containerKind);
    const page=(cursor?:string)=>"pluginId" in connection ? reader.listContainers(cursor) : connection.providerId==="linear" && kind==="project" ? reader.listProjects(cursor) : kind==="list" ? reader.listLists(cursor) : reader.listContainers(cursor);
    const needle=c.text?.trim().toLowerCase() ?? "";
    let cursor=c.cursor, items:ExternalContainer[]=[], scanned=0;
    do {
      const read=await page(cursor);
      items=items.concat(needle ? read.items.filter(i=>i.name.toLowerCase().includes(needle)) : read.items);
      cursor=read.nextCursor ?? undefined;
      scanned++;
    } while (needle && cursor && items.length<50 && scanned<10);
    return {items:items.map(container=>{
      if ("pluginId" in connection) return {...container,kind,scopeId:connection.scopeId,
        key:pluginTargetKey({...connection,kind,containerId:container.id})};
      const target=storedTarget(connection,kind,container);
      return {...container,kind,scopeId:target.scopeId,key:targetKey(target)};
    }),nextCursor:cursor ?? null};
  }
  /** Fill names the stored mapping lacks (legacy entries) on the first read a connection can serve; remember them on this machine. */
  private async named(targets:MappingTarget[]):Promise<MappingTarget[]> {
    if (this.options.liveReadsAvailable===false) return targets;
    return mapBounded(targets,4,async target=>{
      if (target.name || !target.connectionId) return target;
      try {
        const container=await this.reader(target.connectionId).readContainer(target.containerId,target.kind);
        if (!container) return target;
        if (!target.providerId.includes("/")) this.names.set(target.key,{name:container.name,url:container.url});
        return {...target,name:container.name,url:container.url};
      } catch { return target; }
    });
  }
  private decorate(item:ExternalItem|ExternalResource) {
    return {item,associations:this.store.externalLinks().associations(externalResourceId(item.ref))};
  }
}
/** An optional Linear id the caller typed: absent when blank, refused when it is not a UUID. */
function linearUuid(value:string|undefined,label:string):string|undefined {
  const typed=value?.trim();
  if (!typed) return undefined;
  if (!z.string().uuid().safeParse(typed).success) throw new StapleError("validation",`The ${label} must be a UUID; leave it out to read it from the API key`);
  return typed.toLowerCase();
}
function need(value:string|undefined,label:string):string {
  if(!value?.trim()) throw new StapleError("validation",`This integration operation needs a ${label}`);
  return value;
}

/** Replicated references may have no consented context on this machine. */
function storedSource(resource: ExternalResource): ExternalResource | (ResolvedExternalItem & Pick<ExternalResource, "id">) {
  return resource.fetchedAt === null || resource.title === null
    ? { id: resource.id, ref: resource.ref, key: resource.key, url: resource.url }
    : resource;
}

const PLURAL:Record<ContainerKind,string>={repository:"repositories",team:"teams",project:"projects",space:"spaces",list:"lists",board:"boards"};
/** The kind a request names, refused when this provider has no such thing. */
function containerKind(connection:ProviderConnection,requested:ContainerKind|undefined):ContainerKind {
  const kinds=CONTAINER_KINDS[connection.providerId];
  if (requested===undefined) return kinds[0]!;
  if (!kinds.includes(requested)) throw new StapleError("validation",`This connection lists ${kinds.map(k=>PLURAL[k]).join(" or ")}, not that`);
  return requested;
}

function storedTarget(connection:ProviderConnection,kind:ContainerKind,container:ExternalContainer):StoredTarget {
  if (connection.providerId==="jira") return {providerId:"jira",host:connection.host,scopeId:connection.scopeId,kind:"project",containerId:container.id,name:container.name,url:container.url};
  if (connection.providerId==="monday") return {providerId:"monday",host:connection.host,scopeId:connection.scopeId,kind:"board",containerId:container.id,name:container.name,url:container.url};
  if (connection.providerId==="clickup") return {providerId:"clickup",host:"app.clickup.com",scopeId:connection.scopeId,kind:kind==="list" ? "list":"space",containerId:container.id,name:container.name,url:container.url};
  if (connection.providerId==="azure_devops") return {providerId:"azure_devops",host:connection.host,scopeId:connection.scopeId,kind:"project",containerId:container.id.toLowerCase(),name:container.name,url:container.url};
  return connection.providerId==="github"
    ? {providerId:"github",host:connection.host,scopeId:"host",kind:"repository",containerId:container.id,name:container.name,url:container.url}
    : {providerId:"linear",host:"linear.app",scopeId:connection.scopeId,kind:kind==="project" ? "project":"team",containerId:container.id.toLowerCase(),name:container.name,url:container.url};
}

/** What to offer mapping when an item is outside scope: its repository, team, ClickUp space or monday.com board. */
function outsideTarget(item:ResolvedExternalItem,connections:ProviderConnection[]):MappingTarget {
  const r=item.ref;
  const stored:StoredTarget=r.providerId==="jira"
    ? {providerId:"jira",host:r.host,scopeId:r.scopeId,kind:"project",containerId:jiraProject(item),name:null,url:`https://${r.host}/browse/${item.key.replace(/-[0-9]+$/,"")}`}
    : r.providerId==="monday"
    ? {providerId:"monday",host:r.host,scopeId:r.scopeId,kind:"board",containerId:mondayBoard(item),name:null,url:`https://${r.host}/boards/${mondayBoard(item)}`}
    : r.providerId==="clickup"
    ? {providerId:"clickup",host:"app.clickup.com",scopeId:r.scopeId,kind:"space",containerId:clickupSpace(item),name:null,url:null}
    : r.providerId==="github"
    ? {providerId:"github",host:r.host,scopeId:"host",kind:"repository",containerId:r.containerId,name:item.key.replace(/#[0-9]+$/,""),url:item.url.replace(/\/(issues|pull)\/[0-9]+$/,"")}
    : r.providerId==="azure_devops"
    ? {providerId:"azure_devops",host:r.host,scopeId:r.scopeId,kind:"project",containerId:r.containerId,name:item.key.replace(/#[0-9]+$/,""),url:item.url.replace(/\/_workitems\/edit\/[0-9]+$/,"")}
    : {providerId:"linear",host:"linear.app",scopeId:r.scopeId,kind:"team",containerId:r.containerId,name:item.key.replace(/-[0-9]+$/,""),url:null};
  return present(stored,connections);
}

/** A live Jira read always says which project an issue is in; without it there is nothing honest to offer. */
function jiraProject(item:ResolvedExternalItem):string {
  const project=(item as ExternalItem).projectId;
  if (!project) throw new StapleError("unavailable","Jira did not say which project this issue is in; refresh it and try again");
  return project;
}

/** A live monday.com read always says which board an item is on; without it there is nothing honest to offer. */
function mondayBoard(item:ResolvedExternalItem):string {
  const board=(item as ExternalItem).boardId;
  if (!board) throw new StapleError("unavailable","monday.com did not say which board this item is on; refresh it and try again");
  return board;
}

/** A live ClickUp read always says which space a task is in; without it there is nothing honest to offer. */
function clickupSpace(item:ResolvedExternalItem):string {
  const space=(item as ExternalItem).spaceId;
  if (!space) throw new StapleError("unavailable","ClickUp did not say which space this task is in; refresh it and try again");
  return space;
}

function encodeCursor(binding:string,parts:Record<string,string>):string {
  return Buffer.from(JSON.stringify([createHash("sha256").update(binding).digest("hex"),parts])).toString("base64url");
}
function decodeCursor(cursor:string|undefined,binding:string):Record<string,string>|null {
  if (cursor===undefined) return null;
  try {
    const [hash,parts]=z.tuple([z.string(),z.record(z.string().max(4096))]).parse(JSON.parse(Buffer.from(cursor,"base64url").toString("utf8")));
    if (hash!==createHash("sha256").update(binding).digest("hex") || !Object.keys(parts).length) throw new Error();
    return parts;
  } catch { throw new StapleError("cursor_invalid","The search or its scope changed; start again"); }
}

async function mapBounded<T,R>(items:T[],limit:number,fn:(item:T)=>Promise<R>):Promise<R[]> {
  const results:R[]=new Array(items.length);
  let next=0;
  await Promise.all(Array.from({length:Math.min(limit,items.length)},async()=>{
    while (next<items.length) { const i=next++; results[i]=await fn(items[i]!); }
  }));
  return results;
}
