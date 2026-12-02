<template>
  <v-app>
    <v-app-bar app color="primary" dark>
      <v-container class="d-flex">
        <v-spacer></v-spacer>

        <v-btn href="https://github.com/crypto2099/unfrackit/releases/latest/" target="_blank" text>
          <span class="mr-2">Latest Release</span>
          <v-icon>mdi-open-in-new</v-icon>
        </v-btn>
      </v-container>

    </v-app-bar>

    <v-main>
      <v-container class="my-16">
        <div class="mb-8 text-center text-md-start">
          <v-img :src="require('./assets/unfrackit.svg')" contain max-width="512" alt="UnFrack.It by DripDropz"
                 class="mx-auto mx-md-0 mb-8"></v-img>
          <p class="text-start" style="font-family: 'Times New Roman', serif; font-size: 1.5rem; line-height: 1.5em;">
            <strong><em>(verb)</em></strong><br/><br/> To modify and optimize your (Cardano) wallet so you get cheaper
            transactions and fewer errors. <br/><br/>(see also: <strong>Unlock
            Peak
            Degeneracy</strong>)
          </p>
        </div>
        <template v-if="cardano.status === `init`">
          <p>
            Checking for Cardano wallets... </p>
          <v-progress-linear indeterminate height="24" color="primary"></v-progress-linear>
        </template>
        <template v-if="cardano.status === `notfound`">
          <h2 class="mb-4">No Cardano Wallets Found</h2>
          <v-alert color="red" outlined border="left">
            Sorry, we could not detect any Cardano light wallets installed in your browser.
          </v-alert>
          <v-btn color="primary" @click="checkForCardano">Check again</v-btn>
        </template>
        <template v-if="cardano.status === `found`">
          <div class="my-4 text-center text-md-start">
            <v-btn color="primary" x-large @click="connectModal = true">
              Connect Wallet
            </v-btn>
          </div>

        </template>
        <template v-if="cardano.status === `connected`">
          <v-row align="center" justify="center" justify-md="start" class="mb-8">
            <v-chip label class="me-2 mb-2 text-capitalize py-2">
              <v-img :src="cardano.ActiveWallet.icon" class="me-2" contain height="24" width="24"></v-img>
              {{ cardano.ActiveWallet.displayName }} Connected
            </v-chip>
            <template v-if="network === 1">
              <v-chip label color="primary" class="me-2 mb-2">
                MAINNET
              </v-chip>
            </template>
            <template v-else-if="network === 0">
              <v-chip label color="red" dark class="me-2 mb-2 text-uppercase" @click="chooseTestnet = true">
                {{ testnet }} TESTNET
              </v-chip>
            </template>
            <v-btn color="secondary" @click="disconnect" small class="mb-2"
                   :disabled="gettingUTxO || analyzingUTxO || (pendingTx !== null)">
              Disconnect
            </v-btn>
          </v-row>
          <v-form :disabled="gettingUTxO || analyzingUTxO">
            <v-card class="mb-8">
              <v-card-title>
                UnFrack.It Settings
                <v-btn color="primary" @click="resetSettings" small class="ms-2">Reset to Default</v-btn>
              </v-card-title>
              <v-card-text>
                <v-form ref="settings" @submit.prevent="checkWalletBalance" :disabled="gettingUTxO || analyzingUTxO">
                  <v-row align="start">
                    <v-col cols="12" md="6" class=" mt-6">
                      <v-slider label="Bundle Size" min="10" step="5" max="60" thumb-label="always"
                                v-model="settings.bundleSize"></v-slider>
                      <p>
                        Tokens from the same Policy ID will be collected up to bundle size. Policies with more tokens
                        than bundle size will be split into multiple UTxO. Tokens from different policies will be
                        collected up to 1/2 bundle size. </p>
                    </v-col>
                    <v-col cols="12" md="6" class=""></v-col>
                    <v-col cols="12" md="6" class="">
                      <v-switch v-model="settings.isolateFungible" label="Isolate Fungible Tokens"></v-switch>
                      <p>
                        Should we place each fungible token (by Policy ID) on its own, individual UTxO? This can
                        decrease fees and make building transactions easier when interacting with DEXes or paying with
                        fungible tokens. </p>
                    </v-col>
                    <v-col cols="12" md="6" class="">
                      <v-switch v-model="settings.isolateNonfungible" label="Isolate Non-Fungible Tokens"></v-switch>
                      <p>
                        Should non-fungible tokens (NFTs) be grouped and separated onto policy-specific UTxO? This can
                        decrease fees when interacting with marketplaces, staking platforms, or sending tokens between
                        wallets. </p>
                    </v-col>
                    <v-col cols="12" md="6" class="">
                      <v-switch v-model="settings.splitLovelace" label="Subdivide ADA-Only UTxO"></v-switch>
                      <p>
                        If there is leftover ADA included in the transaction (greater than 100 &#8371;), we will
                        subdivide the remaining balance into several separate UTxO by percentage (50, 15, 10, 10, 5, 5,
                        5). This helps the wallet have multiple options when spending ADA only on transactions to
                        decrease fees and increase parallelism. </p>
                    </v-col>
                    <v-col cols="12" md="6" class="">
                      <v-switch v-model="settings.rollupLovelace" label="Roll Up ADA-Only UTxO"></v-switch>
                      <p>
                        By default we will only collect ADA-only UTxO when needed to make additional change for UTxO
                        rebalancing. When this is turned on we will intentionally attempt to collect as many ADA-only
                        UTxO as possible and either lump them together or subdivide them per the previous setting. </p>
                    </v-col>
                    <v-col cols="12" md="6" class="">
                      <v-btn type="submit" color="primary" :disabled="gettingUTxO || analyzingUTxO">Update Settings
                      </v-btn>
                    </v-col>
                  </v-row>
                </v-form>
              </v-card-text>
            </v-card>
          </v-form>
          <p v-if="stakeKey !== null">
            <strong>Connected Account:</strong> <span style="word-break: break-all">{{ stakeKey }}</span>
          </p>
          <p v-if="changeAddress !== null">
            <strong>Change Address:</strong> <span style="word-break: break-all">{{ changeAddress.to_bech32() }}</span>
          </p>
          <template v-if="gettingUTxO">
            <h3>Checking wallet UTxO balance...</h3>
            <v-progress-linear indeterminate height="24" class="mb-4"></v-progress-linear>
          </template>
          <template v-if="UTxOSet !== null">
            <p>
              {{ UTxOSet.len() }} UTxO found on the address!
              <v-btn color="primary" @click="checkWalletBalance" small class="ms-4"
                     :disabled="gettingUTxO || analyzingUTxO || (pendingTx !== null)">
                <v-icon class="me-2">mdi-reload</v-icon>
                Check Again
              </v-btn>
            </p>
            <p>
              <strong>{{ formatAda(toAda(analysis.lovelace)) }}</strong> present in wallet. </p>
            <p>
              <strong>{{ analysis.total_policies }}</strong> token policies with <strong>{{
                analysis.total_tokens
              }}</strong> total, discrete
              tokens present in wallet. </p>
            <p v-if="parametersNote !== null" class="caption text--secondary">{{ parametersNote }}</p>

          </template>
          <p v-else-if="!gettingUTxO">
            <v-btn color="primary" @click="checkWalletBalance" small :disabled="analyzingUTxO || (pendingTx !== null)">
              <v-icon class="me-2">mdi-reload</v-icon>
              Check Again
            </v-btn>
          </p>
          <template v-if="analyzingUTxO">
            <h3>Analyzing UTxO Set...</h3>
            <v-progress-linear indeterminate height="24" class="mb-4"></v-progress-linear>
          </template>
          <template v-else-if="ProposedUTxO.optimized !== null">
            <template v-if="ProposedUTxO.optimized === true">
              <h2>Analysis Complete.</h2>
              <v-alert color="primary" border="left" dark>
                Your wallet is already optimized! We can't find any additional UTxO changes to make at this time!
              </v-alert>
            </template>
            <template v-else>
              <h2>Analysis Complete.</h2>
              <v-btn x-large color="primary" @click="unfrack = true" class="my-4" :disabled="(pendingTx !== null)">
                Click here to UnFrack Your Wallet
              </v-btn>
            </template>
            <v-alert class="my-4" dark color="primary" border="left" v-if="pendingTx !== null">
              You have a current, pending transaction to UnFrack your wallet submitted!<br/> Waiting for your
              wallet to show the new UTxOs. This usually takes one to three minutes.<br/><br/> Transaction ID:
              {{ pendingTx }} <br/> Waiting for: {{ pendingElapsed }} <br/>
              <v-progress-linear color="white" height="12px" indeterminate></v-progress-linear>
              <template v-if="pendingLong">
                <p class="mt-4 mb-2">
                  This is taking longer than usual. We will keep checking until the transaction lands or its time
                  to live runs out.
                </p>
                <v-btn color="white" light small @click="checkWalletNow">Check my wallet now</v-btn>
              </template>
            </v-alert>
          </template>
        </template>
      </v-container>
    </v-main>

    <v-footer>
      <v-container>
        <v-row>
          <v-col>
            <p>
              Made with
              <v-icon color="red">mdi-heart</v-icon>
              by the team at <a href="https://dripdropz.io" target="_blank">DripDropz</a>
            </p>
            <p>&copy; 2023-2026 Adam K. Dean</p>
          </v-col>
          <v-col class="text-start text-md-end">
            <p>
              Released without warranty as open source: code under
              <a href="https://www.apache.org/licenses/LICENSE-2.0" target="_blank">Apache-2.0</a>,
              documentation under
              <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank">CC BY 4.0</a> <br/> <a
                href="https://github.com/crypto2099/unfrackit" target="_blank"> View Project on GitHub
              <v-icon>mdi-github</v-icon>
            </a>
            </p>
            <p>
              Version: {{ version.Major }}.{{ version.Minor }}.{{ version.Revision }}
              <v-chip small label color="primary">{{ version.Tag }}</v-chip>
            </p>
          </v-col>
        </v-row>

      </v-container>

    </v-footer>
    <v-dialog v-model="connectModal" max-width="512">
      <v-card>
        <v-card-title>Connect Your Wallet</v-card-title>
        <v-card-text>
          <v-btn v-for="wallet in cardano.Wallets" :key="wallet.key" block class="wallet-btn mb-2 text-start" x-large
                 @click="connectTo(wallet)" :loading="!!walletLoading[wallet.key]">
            <v-img :src="wallet.icon" max-width="24" height="24" class="me-2" contain :alt="wallet.displayName"></v-img>
            Connect {{ wallet.displayName }}
          </v-btn>
        </v-card-text>
      </v-card>
    </v-dialog>
    <v-dialog v-model="unfrack" max-width="512" persistent>
      <v-card>
        <v-card-text class="text-center pt-4">
          <h3>UnFrackIt is brought to you by the team at</h3>
          <v-img class="mx-auto" :src="require('./assets/dripdropz.svg')" alt="DripDropz" contain
                 max-width="256"></v-img>
        </v-card-text>
        <v-card-text>
          If you appreciate this service and would like to support our team there are three ways you can help!
        </v-card-text>
        <v-card-text>
          <ul class="body-1">
            <li>
              Visit and use <a href="https://dripdropz.io" target="_blank">DripDropz.io</a> and claim your free tokens
              every epoch!
            </li>
            <li>
              Mint a Drippyz NFT from <a href="https://drippyz.buffybot.io"
                                         target="_blank">https://drippyz.buffybot.io</a>!
            </li>
            <li>
              Include a tip in your transaction by clicking the button below or sending it to <a
                href="https://handle.me/unfrackit" target="_blank" class="font-weight-bold">$unfrackit</a>
            </li>
          </ul>
        </v-card-text>
        <v-card-text class="text-center" v-if="network === 1">
          <template v-if="ProposedUTxO.addTip">
            <p class="body-1">
              Please choose a tip amount: </p>
            <v-btn-toggle v-model="ProposedUTxO.tip" tile group color="primary">
              <v-btn value="1">1 &#8371;</v-btn>
              <v-btn value="5">5 &#8371;</v-btn>
              <v-btn value="10">10 &#8371;</v-btn>
              <v-btn value="0">No Tip For You!</v-btn>
            </v-btn-toggle>
          </template>
          <template v-else>
            <v-btn large color="primary" @click="ProposedUTxO.addTip = true; ProposedUTxO.tip = '1'">
              Add a Tip!
            </v-btn>
          </template>
        </v-card-text>
        <v-card-actions class="justify-space-between">
          <v-btn large color="secondary" @click="unfrack = false">Cancel</v-btn>
          <v-btn large color="primary" @click="doUnFrack" :loading="building">
            LFG! UnFrack My Wallet!
          </v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>
    <v-dialog v-model="chooseTestnet" max-width="512" persistent>
      <v-card>
        <v-card-title>Choose Your Testnet</v-card-title>
        <v-card-text>
          <v-btn v-for="(label, name) in testnets" :key="name" block class="mb-2 text-start"
                 @click="testnet = name; chooseTestnet = false;">
            {{ label }}
          </v-btn>
        </v-card-text>
      </v-card>
    </v-dialog>
  </v-app>
</template>

<script>
// import * as CSL from "./lib/CardanoSerializationLib";
import * as CSL from "@emurgo/cardano-serialization-lib-asmjs"
import stringify from "fast-safe-stringify";
import version from './version.json';
import {DEFAULT_PARAMETERS, loadProtocolParameters} from './protocol-parameters.js';
import {currentSlot, ttlFor} from './slots.js';

const SETTINGS_KEY = 'UnFrackItSettings';
// Listing ends at the wallet's end signals; this ceiling (100,000 UTxOs) only stops a
// wallet that never sends one.
const PAGE_LIMIT = 100;
const MAX_PAGES = 1000;
// Polling for a submitted transaction: every 30 s; after 30 min a "check now" button
// appears; the pending state ends 120 slots after the transaction's TTL at the latest.
const PENDING_POLL_MS = 30000;
const PENDING_NOTICE_MS = 30 * 60 * 1000;
const TTL_GRACE_SLOTS = 120;
// The clock check blocks building when the device clock is this far behind fetched_at.
const CLOCK_BEHIND_LIMIT_S = 1800;

function escapeHtml(text) {
  return String(text)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
}

// The reason a wallet gave: CIP-30 errors carry `info`, Error objects `message`.
function errorText(e) {
  if (e && typeof e === 'object') {
    if (typeof e.info === 'string' && e.info !== '') {
      return e.info;
    }
    if (typeof e.message === 'string' && e.message !== '') {
      return e.message;
    }
  }
  return String(e);
}

// CIP-30 PaginateError: {maxSize}. One wallet rejects with the JSON string of it.
function isPaginateError(e) {
  if (e && typeof e === 'object' && typeof e.maxSize === 'number') {
    return true;
  }
  const text = typeof e === 'string' ? e : (e && typeof e.message === 'string' ? e.message : null);
  if (text === null) {
    return false;
  }
  try {
    const parsed = JSON.parse(text);
    return !!parsed && typeof parsed === 'object' && typeof parsed.maxSize === 'number';
  } catch (err) {
    return false;
  }
}

// The key that signs for an input: its payment credential, or the whole address for
// Byron addresses.
function signingKeyOf(bech32) {
  try {
    const address = CSL.Address.from_bech32(bech32);
    for (const kind of [CSL.BaseAddress, CSL.EnterpriseAddress, CSL.PointerAddress]) {
      const typed = kind.from_address(address);
      if (typed) {
        return typed.payment_cred().to_hex();
      }
    }
  } catch (e) {
    // Not a Shelley address.
  }
  return bech32;
}

class Paginate {
  constructor(page, limit) {
    this.page = page;
    this.limit = limit;
  }
}

const analysis_format = {
  lovelace: 0,
  total_tokens: 0,
  total_policies: 0,
  fungible: {},
  nonfungible: {},
  tokens: {}
};

const default_settings = {
  bundleSize: 30,
  isolateFungible: false,
  splitLovelace: true,
  isolateNonfungible: false,
  rollupLovelace: true,
};

const default_proposed = {
  input_lovelace: 0,
  output_lovelace: 0,
  total_tokens: 0,
  token_keep: 0,
  fees: 0,
  addTip: false,
  tip: 0,
  inputs: [],
  inputs_json: {},
  outputs: [],
  outputs_json: [],
  optimized: null,
  steps: [],
  staging: {
    inputs: {},
    outputs: [],
    balance_tokens: []
  }
};
export default {
  name: "App",

  components: {},

  data: () => ({
    version: version,
    connectModal: false,
    walletLoading: {},
    analyzingUTxO: false,
    gettingUTxO: false,
    stakeKey: null,
    changeAddress: null,
    UTxOSet: null,
    settings: null,
    unfrack: false,
    analyzedUTxO: [],
    analysis: JSON.parse(stringify(analysis_format)),
    ProposedUTxO: JSON.parse(stringify(default_proposed)),
    inputTokens: [],
    building: false,
    pendingTx: null,
    pendingInputs: [],
    pendingSince: null,
    pendingTtl: null,
    clockNow: Date.now(),
    watchingTx: null,
    protocolParameters: null,
    parametersStatus: null,
    network: null,
    testnet: 'preprod',
    chooseTestnet: false,
    testnets: {
      preprod: 'Pre-Production',
      preview: 'Preview'
    }
  }),
  computed: {
    networkName() {
      if (this.network === 0) {
        return this.testnet;
      }
      return 'mainnet';
    },
    // The parameters every fee and size calculation reads.
    parameters() {
      return this.protocolParameters || DEFAULT_PARAMETERS[this.networkName];
    },
    parametersNote() {
      const status = this.parametersStatus;
      if (status === null) {
        return null;
      }
      if (status.source === 'default') {
        return 'Fee parameters: built-in defaults.';
      }
      if (status.stale) {
        return `Fee parameters: epoch ${this.parameters.epoch}, loaded from ${status.source}.`;
      }
      return null;
    },
    pendingElapsed() {
      if (this.pendingSince === null) {
        return '';
      }
      const seconds = Math.max(0, Math.floor((this.clockNow - this.pendingSince) / 1000));
      return `${Math.floor(seconds / 60)} min ${String(seconds % 60).padStart(2, '0')} s`;
    },
    pendingLong() {
      return this.pendingSince !== null && this.clockNow - this.pendingSince >= PENDING_NOTICE_MS;
    }
  },
  methods: {
    showError(msg, title) {
      this.$swal.fire({
        icon: "error",
        title: title || "Error",
        html: msg,
        showConfirmButton: true,
        allowOutsideClick: false
      });
    },
    showSuccess(msg, title) {
      this.$swal.fire({
        icon: "check",
        title: title || "Success",
        html: msg,
        showConfirmButton: true,
        allowOutsideClick: false
      });
    },
    describeConnectError(e) {
      const msg = (e && (e.info || e.message)) || String(e);
      // Wallets that freeze their CIP-30 API object (e.g. Lace) throw a TypeError
      // when the dApp tries to write a property onto the wallet handle.
      if (/not extensible|frozen|read.?only/i.test(msg)) {
        return `This wallet's API is locked down and rejected the connection. Try reloading the page; if the problem persists, please report it.`;
      }
      // CIP-30 APIError codes: -1 InvalidRequest, -2 InternalError, -3 Refused, -4 AccountChange
      if (e && e.code === -3) {
        return `The wallet declined the connection request. Please approve it in the wallet popup and try again.`;
      }
      if (e && e.code === -1) {
        return `The wallet reported an invalid connection request.`;
      }
      return `Could not connect: ${msg}. Make sure a dApp account is selected and the wallet is unlocked.`;
    },
    async connectTo(wallet) {
      this.$set(this.walletLoading, wallet.key, true);
      try {
        await this.connect(wallet);
      } catch (e) {
        this.$set(this.walletLoading, wallet.key, false);
        this.showError(escapeHtml(this.describeConnectError(e)));
        return;
      }

      let connected;
      try {
        connected = await this.readWallet(true);
      } finally {
        this.$set(this.walletLoading, wallet.key, false);
      }
      if (!connected) {
        return;
      }
      this.connectModal = false;
      await this.checkWalletBalance();
    },
    // Read what the app needs from a newly enabled wallet: stake address (display
    // only), destination address and network. Returns false, after showing why,
    // when the wallet has no address to send to.
    async readWallet(firstConnect) {
      this.stakeKey = await this.getStakeKey();

      const address = await this.getChangeAddress();
      if (address === null) {
        this.showError("This wallet has no address to send to.");
        this.disconnect();
        return false;
      }
      this.changeAddress = address;

      try {
        this.network = await this.getWalletNetwork();
        if (this.network === 0 && firstConnect) {
          this.chooseTestnet = true;
        }
      } catch (e) {
        console.error("Could not detect the wallet's connected network?", e);
      }
      await this.refreshParameters(this.networkName);
      return true;
    },
    async refreshParameters(network) {
      try {
        const result = await loadProtocolParameters(network, {baseUrl: process.env.BASE_URL});
        // A slower load for another network must not replace the current one.
        if (network !== this.networkName) {
          return;
        }
        this.protocolParameters = result.parameters;
        this.parametersStatus = {source: result.source, stale: result.stale, fetchedAt: result.fetchedAt};
        console.info(`Protocol parameters for ${network}: epoch ${result.parameters.epoch}, source ${result.source}${result.stale ? ', stale' : ''}`);
      } catch (e) {
        console.error("Could not load protocol parameters:", e);
      }
    },
    disconnect() {
      this.stakeKey = null;
      this.changeAddress = null;
      this.UTxOSet = null;
      this.network = null;
      this.analyzedUTxO = [];
      this.analysis = JSON.parse(stringify(analysis_format));
      this.ProposedUTxO = JSON.parse(stringify(default_proposed));
      this.changeWallet();
    },
    loadSettings() {
      let stored = null;
      try {
        stored = JSON.parse(localStorage.getItem(SETTINGS_KEY));
      } catch (e) {
        console.info("Ignoring unreadable settings:", e);
      }
      const settings = JSON.parse(stringify(default_settings));
      if (stored !== null && typeof stored === 'object' && !Array.isArray(stored)) {
        for (const key of Object.keys(default_settings)) {
          if (typeof stored[key] === typeof default_settings[key]) {
            settings[key] = stored[key];
          }
        }
      }
      this.settings = settings;
    },
    saveSettings() {
      try {
        localStorage.setItem(SETTINGS_KEY, stringify(this.settings));
      } catch (e) {
        console.info("Settings not saved:", e);
      }
    },
    // Every UTxO the wallet lists, paging from 0 until the wallet signals the end:
    // null, an empty page, a page that is not exactly full, a page with nothing new,
    // or a PaginateError (any page, including page 0). Calls onUtxo(utxo, id) once per
    // distinct UTxO and returns the set of "txhash#index" ids.
    async listWalletUtxos(onUtxo) {
      const ids = new Set();
      for (let page = 0; ; page++) {
        if (page >= MAX_PAGES) {
          throw new Error(`Your wallet listed more than ${(MAX_PAGES * PAGE_LIMIT).toLocaleString('en-US')} UTxOs without reaching the end of its list.`);
        }
        let batch;
        try {
          batch = await this.cardano.Wallet.getUtxos(undefined, new Paginate(page, PAGE_LIMIT));
        } catch (e) {
          if (isPaginateError(e)) {
            break;
          }
          throw e;
        }
        if (!Array.isArray(batch) || batch.length === 0) {
          break;
        }
        let added = 0;
        for (const hex of batch) {
          const utxo = CSL.TransactionUnspentOutput.from_bytes(this.fromHex(hex));
          const input = utxo.input();
          const id = input.transaction_id().to_hex() + '#' + input.index();
          if (!ids.has(id)) {
            ids.add(id);
            added++;
            if (onUtxo) {
              onUtxo(utxo, id);
            }
          }
          utxo.free();
        }
        if (added === 0 || batch.length !== PAGE_LIMIT) {
          break;
        }
      }
      return ids;
    },
    async checkWalletBalance() {
      this.saveSettings();
      this.gettingUTxO = true;
      this.UTxOSet = null;
      this.analyzedUTxO = [];
      this.analysis = JSON.parse(stringify(analysis_format));
      this.ProposedUTxO = JSON.parse(stringify(default_proposed));
      let stage = 'read';
      try {
        let reconnected = false;
        for (; ;) {
          try {
            const UTxOSet = CSL.TransactionUnspentOutputs.new();
            await this.listWalletUtxos((utxo) => UTxOSet.add(utxo));
            this.UTxOSet = UTxOSet;
            break;
          } catch (e) {
            // CIP-30 AccountChange: enable() again (the wallet does not ask) and
            // read the new account, once.
            if (e && e.code === -4 && !reconnected) {
              reconnected = true;
              await this.connect(this.cardano.ActiveWallet);
              if (!(await this.readWallet(false))) {
                return;
              }
              continue;
            }
            throw e;
          }
        }
        this.gettingUTxO = false;
        stage = 'analyze';
        await this.analyzeUTxO();
      } catch (e) {
        console.error(`Wallet ${stage} error:`, e);
        if (stage === 'read') {
          this.showError(`Couldn't read your wallet: ${escapeHtml(errorText(e))}`);
        } else {
          this.showError(`Couldn't analyze your wallet: ${escapeHtml(errorText(e))}`);
        }
      } finally {
        this.gettingUTxO = false;
        this.analyzingUTxO = false;
      }
    },
    doBalanceTxn() {
      // Remove any ADA-only UTXO Outputs
      const change_address = this.changeAddress.to_bech32();
      this.ProposedUTxO.outputs = this.ProposedUTxO.outputs.filter((output) => {
        return !(output.address().to_bech32() === change_address && (output.amount().multiasset() === undefined || output.amount().multiasset() === null));
      });
      this.ProposedUTxO.outputs_json = this.ProposedUTxO.outputs_json.filter((output) => {
        return !(output.address === change_address && (output.amount.multiasset === null || output.amount.multiasset === undefined));
      });

      this.ProposedUTxO.token_keep = BigInt(0);

      for (const output of this.ProposedUTxO.outputs_json) {
        try {
          this.ProposedUTxO.token_keep += BigInt(output.amount.coin);
        } catch (e) {
          console.error("Error attempting to add output coin amount!", e);
        }
      }

      // The 636 bytes added before the fee formula assume the Babbage limits (16384-byte transactions).
      const {minFeeA, minFeeB, maxTxSize} = this.parameters;
      const tx_size = maxTxSize - this.estimateSize(this.ProposedUTxO);
      let estimated_fees = BigInt(((tx_size + 636) * minFeeA) + minFeeB);

      console.log("Estimated fees are", estimated_fees, tx_size);

      let lovelace_balance = this.ProposedUTxO.input_lovelace - this.ProposedUTxO.token_keep - estimated_fees;

      console.log("Lovelace Balance", lovelace_balance);

      const not_enough_ada = "Not enough ADA to make change. Add some ADA to the wallet and try again.";
      let iterations = 1;
      while (lovelace_balance < 1000000n) {
        console.log("Lovelace balance is less than 1A?");
        if (iterations >= 100) {
          this.showError(not_enough_ada);
          return false;
        }

        let inputs_added = 0;
        for (const utxo_input of this.analyzedUTxO) {
          if (utxo_input.output.amount.multiasset === null) {
            // Lovelace-only input, let's grab it!
            const tx_id = utxo_input.input.transaction_id + '#' + utxo_input.input.index;
            if (this.ProposedUTxO.inputs_json[tx_id] === undefined) {
              this.ProposedUTxO.inputs_json[tx_id] = utxo_input;
              this.ProposedUTxO.inputs.add_regular_input(
                  this.changeAddress,
                  CSL.TransactionInput.from_json(stringify(utxo_input.input)),
                  CSL.Value.from_json(stringify(utxo_input.output.amount))
              );
              const input_coin_amt = BigInt(utxo_input.output.amount.coin);
              this.ProposedUTxO.input_lovelace += input_coin_amt;
              inputs_added++;

              const tx_size = maxTxSize - this.estimateSize(this.ProposedUTxO);
              estimated_fees = BigInt(((tx_size + 636) * minFeeA) + minFeeB);

              console.log("Estimated fees are", estimated_fees, tx_size);

              lovelace_balance = this.ProposedUTxO.input_lovelace - this.ProposedUTxO.token_keep - estimated_fees;
              if (lovelace_balance >= 1000000n) {
                break;
              }
            }
          }
        }
        const tx_size = maxTxSize - this.estimateSize(this.ProposedUTxO);
        estimated_fees = BigInt(((tx_size + 636) * minFeeA) + minFeeB);

        console.log("Estimated fees are", estimated_fees, tx_size);
        lovelace_balance = this.ProposedUTxO.input_lovelace - this.ProposedUTxO.token_keep - estimated_fees;
        if (inputs_added === 0 && lovelace_balance < 1000000n) {
          // No ADA-only input is left to add, so change can never reach 1 ADA.
          this.showError(not_enough_ada);
          return false;
        }
        iterations++;
      }

      if (lovelace_balance > 100000000 && this.settings.splitLovelace) {
        console.log(`Splitting lovelace balance... ${lovelace_balance}`);
        const fee_increase = BigInt(430);
        estimated_fees += fee_increase;
        lovelace_balance -= fee_increase;
        const lovelace_to_split = parseInt(lovelace_balance);
        const splits = [
          Math.floor(lovelace_to_split * 0.5),
          Math.floor(lovelace_to_split * 0.15),
          Math.floor(lovelace_to_split * 0.1),
          Math.floor(lovelace_to_split * 0.1),
          Math.floor(lovelace_to_split * 0.05),
          Math.floor(lovelace_to_split * 0.05),
          Math.floor(lovelace_to_split * 0.05)
        ];

        let lovelace_split = 0;

        for (const value of splits) {
          lovelace_split += value;
        }

        const lovelace_remainder = lovelace_to_split - lovelace_split;
        if (lovelace_remainder) {
          splits[4] += lovelace_remainder;
        }

        for (const value of splits) {
          const output = CSL.TransactionOutputBuilder
              .new()
              .with_address(this.changeAddress)
              .next()
              .with_coin(
                  CSL.BigNum.from_str(value.toString())
              ).build();
          this.ProposedUTxO.outputs.push(output);
          this.ProposedUTxO.outputs_json.push(JSON.parse(output.to_json()));
        }

      } else {
        console.log("Dumping all remaining lovelace...");
        const fee_increase = BigInt(70);
        estimated_fees += fee_increase;
        lovelace_balance -= fee_increase;

        const output = CSL.TransactionOutputBuilder
            .new()
            .with_address(this.changeAddress)
            .next()
            .with_coin(
                CSL.BigNum.from_str(lovelace_balance.toString())
            ).build();
        this.ProposedUTxO.outputs.push(output);
        this.ProposedUTxO.outputs_json.push(JSON.parse(output.to_json()));
      }

      this.ProposedUTxO.fees = estimated_fees;

      console.log(`Done balancing transaction... estimated fees are... ${estimated_fees}`);
      return true;
    },
    async doUnFrack() {
      if (this.building || this.pendingTx !== null) {
        return;
      }
      this.building = true;
      try {
        await this.buildSignSubmit();
      } finally {
        this.building = false;
      }
    },
    async buildSignSubmit() {
      await this.refreshParameters(this.networkName);

      // The parameters file's fetched_at is never later than the real time, so a
      // device clock far behind it would give a TTL that is already in the past.
      const status = this.parametersStatus;
      if (status !== null && status.fetchedAt !== null) {
        const behind = status.fetchedAt - Date.now() / 1000;
        if (behind > CLOCK_BEHIND_LIMIT_S) {
          this.showError(`Your device clock is about ${Math.round(behind / 60)} minutes behind. Fix it before signing, or the network will reject the transaction.`);
          this.unfrack = false;
          return;
        }
      }

      let tx;
      let ttl;
      try {
        let unfrackit_address;
        if (this.network === 0) {
          unfrackit_address = 'addr_test1vz4ajuum47atvtf0vh0y9754cnryuzpa0h5lq8cgp5ml4lshrl9ch';
        } else {
          unfrackit_address = 'addr1v8v7p3truluykd2jy2g5a55h4rgt50q0lk89tfjtwqe9tggg5jenv';
        }
        if (this.network === 1) {
          if (this.ProposedUTxO.tip > 0) {
            // Check if we already have a tip in the output sets... Don't want to add multiple tips!
            const tip_amt = this.toLovelace(this.ProposedUTxO.tip);
            let tip_found = false;
            for (const output of this.ProposedUTxO.outputs_json) {
              if (output.address === unfrackit_address) {
                output.amount.coin = tip_amt;
                tip_found = true;
              }
            }
            if (!tip_found) {
              console.log("Adding new tip");
              const output = CSL.TransactionOutputBuilder
                  .new()
                  .with_address(
                      CSL.Address.from_bech32(unfrackit_address)
                  ).next()
                  .with_coin(
                      CSL.BigNum.from_str(tip_amt.toString())
                  ).build();
              this.ProposedUTxO.outputs.push(output);
              this.ProposedUTxO.outputs_json.push(JSON.parse(output.to_json()));
            } else {
              console.log("Updating existing tip");
              for (const output of this.ProposedUTxO.outputs) {
                if (output.address().to_bech32() === unfrackit_address) {
                  output.amount().set_coin(CSL.BigNum.from_str(tip_amt.toString()));
                }
              }
            }

          } else {
            console.log("Removing existing tip");
            // Need to remove an output if we already added a tip previously
            this.ProposedUTxO.outputs_json = this.ProposedUTxO.outputs_json.filter((output) => output.address !== unfrackit_address);
            this.ProposedUTxO.outputs = this.ProposedUTxO.outputs.filter((output) => output.address().to_bech32() !== unfrackit_address);
          }
        }

        console.log("Attempting to balance transaction");
        if (!this.doBalanceTxn()) {
          this.unfrack = false;
          return;
        }

        const txBuilder = this.prepareTransaction(this.parameters);

        const aux_data = CSL.AuxiliaryData.new();
        const metadata = CSL.GeneralTransactionMetadata.new();
        metadata.insert(
            CSL.BigNum.from_str('674'),
            CSL.encode_json_str_to_metadatum(stringify({
              msg: [
                "https://unfrack.it"
              ]
            }))
        );
        aux_data.set_metadata(metadata);

        txBuilder.add_json_metadatum(
            CSL.BigNum.from_str('674'),
            stringify({
              msg: [
                "https://unfrack.it"
              ]
            })
        );

        console.log("Added metadata");

        txBuilder.set_inputs(this.ProposedUTxO.inputs);

        console.log("Set inputs");

        for (const output of this.ProposedUTxO.outputs) {
          txBuilder.add_output(output);
        }

        console.log("Added outputs!");

        txBuilder.set_fee(CSL.BigNum.from_str(this.ProposedUTxO.fees.toString()));

        console.log("Set fees");

        // Valid for one hour: after that slot the transaction can never land.
        ttl = ttlFor(this.networkName);
        txBuilder.set_ttl_bignum(CSL.BigNum.from_str(String(ttl)));

        const txBuilt = txBuilder.build();
        tx = CSL.Transaction.new(txBuilt, CSL.TransactionWitnessSet.new(), aux_data);
      } catch (e) {
        console.error("Error Building Transaction", e);
        this.showError(`Couldn't build the transaction: ${escapeHtml(errorText(e))}`);
        this.unfrack = false;
        return;
      }

      // partialSign false: every input belongs to this wallet, so a wallet that cannot
      // sign them all must say so before anything is submitted.
      let witness;
      try {
        witness = await this.cardano.Wallet.signTx(tx.to_hex(), false);
      } catch (e) {
        console.error("Failed to sign?", e);
        if (e && e.code === 2) {
          this.showError("Your wallet said no. Nothing was sent; your UTxOs are exactly as fracked as before.");
        } else if (e && e.code === 1) {
          this.showError(`Your wallet couldn't sign every input: ${escapeHtml(errorText(e))}. Nothing was sent. Some UTxOs may belong to a script or another account.`);
        } else {
          this.showError(`Your wallet couldn't sign the transaction: ${escapeHtml(errorText(e))}. Nothing was sent.`);
        }
        this.unfrack = false;
        return;
      }

      let signedTx;
      let txHash;
      try {
        const witnessSet = CSL.TransactionWitnessSet.new();
        const totalVkeys = CSL.Vkeywitnesses.new();

        const addWitness = CSL.TransactionWitnessSet.from_bytes(this.fromHex(witness));
        const addVkeys = addWitness.vkeys();
        if (addVkeys) {
          for (let i = 0; i < addVkeys.len(); i++) {
            totalVkeys.add(addVkeys.get(i));
          }
        }

        witnessSet.set_vkeys(totalVkeys);
        signedTx = CSL.Transaction.new(
            tx.body(),
            witnessSet,
            tx.auxiliary_data()
        );
        txHash = CSL.FixedTransaction.from_bytes(signedTx.to_bytes()).transaction_hash().to_hex();
      } catch (e) {
        console.error("Witness Error", e);
        this.showError(`Couldn't read the signature your wallet returned: ${escapeHtml(errorText(e))}. Nothing was sent.`);
        this.unfrack = false;
        return;
      }

      const spent = Object.keys(this.ProposedUTxO.inputs_json);
      try {
        const response = await this.cardano.Wallet.submitTx(
            this.toHex(signedTx.to_bytes())
        );
        // Response === TX ID
        console.log("Result", response, txHash);
        this.showSuccess(`Transaction ID ${escapeHtml(txHash)} has been submitted to the blockchain.<br />Please allow a few minutes for the transaction to be confirmed.`, `You UnFracked It!`);
        this.pendingTx = txHash;
        this.pendingInputs = spent;
        this.pendingSince = Date.now();
        this.pendingTtl = ttl;
        this.clockNow = Date.now();
        this.unfrack = false;
      } catch (e) {
        console.error("Submit Error", e);
        this.showError(`Sorry, we couldn't submit your transaction: ${escapeHtml(errorText(e))}<br />Please try again later!`);
        this.unfrack = false;
      }
    },
    clearPending() {
      this.pendingTx = null;
      this.pendingInputs = [];
      this.pendingSince = null;
      this.pendingTtl = null;
    },
    async checkWalletNow() {
      this.clearPending();
      await this.checkWalletBalance();
    },
    // Runs every 30 s while a transaction is pending. It has landed when the wallet no
    // longer lists any of its inputs and lists one of its outputs. Once the TTL (plus
    // 120 slots for wallet backend lag) has passed it can never land: if an input is
    // still listed it expired; if none is, it landed and its outputs are already spent
    // or not shown, so the wallet is read again either way.
    async pollPending() {
      if (this.pendingTx === null || this.pollingPending) {
        return;
      }
      this.pollingPending = true;
      const txHash = this.pendingTx;
      try {
        const ids = await this.listWalletUtxos();
        if (this.pendingTx !== txHash) {
          return;
        }
        const inputsGone = this.pendingInputs.every((id) => !ids.has(id));
        const outputSeen = [...ids].some((id) => id.startsWith(txHash + '#'));
        const pastTtl = currentSlot(this.networkName) >= this.pendingTtl + TTL_GRACE_SLOTS;
        if (inputsGone && (outputSeen || pastTtl)) {
          this.clearPending();
          await this.checkWalletBalance();
        } else if (pastTtl) {
          this.clearPending();
          this.showError("The transaction expired without landing (its time to live was one hour). Nothing was spent. Check again to start over.");
        }
      } catch (e) {
        // Wallets can throw while busy; the next tick tries again.
        console.info("Pending transaction check skipped:", e);
      } finally {
        this.pollingPending = false;
      }
    },
    getAllTokensSorted(entry_tokens) {
      const all_tokens = [];
      for (const [policy, tokens] of Object.entries(entry_tokens)) {
        const policy_tokens = {
          policy_id: policy,
          tokens: []
        };
        for (const [token_id, quantity] of Object.entries(tokens)) {
          policy_tokens.tokens.push({
            policy_id: policy,
            token_id: token_id,
            quantity: quantity
          });
        }

        policy_tokens.tokens.sort((a, b) => {
          const tokenA = a.token_id;
          const tokenB = b.token_id;

          if (tokenA < tokenB) {
            return -1;
          }

          if (tokenA > tokenB) {
            return 1;
          }

          let quantity_diff = 0;
          try {
            quantity_diff = BigInt(a.quantity.toString()) - BigInt(b.quantity.toString());
          } catch (e) {
            console.error("Could not generate quantity diff?", a.quantity, b.quantity);
            throw e;
          }

          return quantity_diff;
        });

        all_tokens.push(policy_tokens);
      }

      all_tokens.sort((a, b) => {
        const policyA = a.policy_id;
        const policyB = b.policy_id;

        if (policyA < policyB) {
          return -1;
        }

        if (policyA > policyB) {
          return 1;
        }

        return 0;
      });

      return all_tokens;
    },
    handleBundled(token_outputs) {
      for (const output_tokens of token_outputs) {
        const output = this.makeOutput(output_tokens);

        // const bail_out_level = 1024;
        // const tx_size = this.estimateSize(this.ProposedUTxO);
        // if (tx_size < bail_out_level) {
        //     console.log("We don't have room to process anymore! Bail out!");
        //     break;
        // }

        // if (add_inputs === true) {
        //     for (const token of output_tokens) {
        //         for (const utxo_input of this.analyzedUTxO) {
        //             if (utxo_input.output.amount.multiasset === null) {
        //                 continue;
        //             }
        //             if (utxo_input.output.amount.multiasset[token.policy_id] === undefined) {
        //                 continue;
        //             }
        //             if (utxo_input.output.amount.multiasset[token.policy_id][token.token_id] === undefined) {
        //                 continue;
        //             }
        //
        //             const input_amount = stringify(utxo_input.output.amount);
        //             const output_amount = stringify(JSON.parse(output.to_json()).amount);
        //
        //             if (input_amount === output_amount) {
        //                 continue loopOutputs;
        //             }
        //
        //             const tx_id = utxo_input.input.transaction_id + '#' + utxo_input.input.index;
        //             if (this.ProposedUTxO.inputs_json[tx_id] === undefined) {
        //                 this.ProposedUTxO.inputs_json[tx_id] = utxo_input;
        //                 this.ProposedUTxO.inputs.add_input(
        //                     this.changeAddress,
        //                     CSL.TransactionInput.from_json(stringify(utxo_input.input)),
        //                     CSL.Value.from_json(stringify(utxo_input.output.amount))
        //                 );
        //                 let input_coin_amt;
        //                 try {
        //                     input_coin_amt = BigInt(utxo_input.output.amount.coin.toString());
        //                 } catch (e) {
        //                     console.error("Could not get input coin amount?", e);
        //                     console.info(utxo_input);
        //                     input_coin_amt = 0;
        //                 }
        //                 this.ProposedUTxO.input_lovelace += input_coin_amt;
        //             }
        //
        //         }
        //     }
        // }

        this.ProposedUTxO.outputs.push(output);
        this.ProposedUTxO.outputs_json.push(JSON.parse(output.to_json()));
      }
    },
    findNeededInputs(output) {
      const inputs = {};


      const mock_output = this.makeOutput(output);

      for (const token of output) {
        for (const utxo_input of this.analyzedUTxO) {
          if (utxo_input.output.amount.multiasset === null) {
            continue;
          }
          if (utxo_input.output.amount.multiasset[token.policy_id] === undefined) {
            continue;
          }
          if (utxo_input.output.amount.multiasset[token.policy_id][token.token_id] === undefined) {
            continue;
          }

          const tx_id = utxo_input.input.transaction_id + '#' + utxo_input.input.index;
          if (inputs[tx_id] === undefined) {
            inputs[tx_id] = utxo_input;
          }
        }
      }

      if (Object.entries(inputs).length === 1) {
        const mock_input = Object.entries(inputs)[0][1];

        const input_amount = stringify(mock_input.output.amount);
        const output_amount = stringify(JSON.parse(mock_output.amount().to_json()));

        if (input_amount === output_amount) {
          console.log("UTxO already optimized...");
          return -1;
        }
      }

      return inputs;
    },
    async analyzeUTxO() {
      this.analyzingUTxO = true;

      for (let i = 0; i < this.UTxOSet.len(); i++) {
        const UTxO = this.UTxOSet.get(i);
        const JSONUTxO = JSON.parse(await UTxO.to_json());
        if (this.analysis.lovelace === undefined || typeof this.analysis.lovelace === "number") {
          this.analysis.lovelace = BigInt(0);
        }
        this.analysis.lovelace += BigInt(JSONUTxO.output.amount.coin.toString());
        if (JSONUTxO.output.amount.multiasset !== null) {
          for (const [policy, tokens] of Object.entries(JSONUTxO.output.amount.multiasset)) {
            if (this.analysis.tokens[policy] === undefined) {
              this.analysis.tokens[policy] = {};
            }
            for (const [token_id, quantity] of Object.entries(tokens)) {
              if (this.analysis.tokens[policy][token_id] === undefined) {
                this.analysis.tokens[policy][token_id] = BigInt('0');
              }
              this.analysis.tokens[policy][token_id] += BigInt(quantity.toString());
            }
          }
        }
        this.analyzedUTxO.push(JSONUTxO);
      }

      if (Object.entries(this.analysis.tokens).length) {
        for (const [policy, tokens] of Object.entries(this.analysis.tokens)) {
          this.analysis.total_policies++;
          for (const [token_id, quantity] of Object.entries(tokens)) {
            this.analysis.total_tokens++;
            let token_type;
            if (quantity > 1) {
              token_type = 'fungible';
            } else {
              token_type = 'nonfungible';
            }
            if (this.analysis[token_type][policy] === undefined) {
              this.analysis[token_type][policy] = {};
            }
            this.analysis[token_type][policy][token_id] = quantity;
            delete this.analysis.tokens[policy][token_id];
          }
          delete this.analysis.tokens[policy];
        }
      }

      this.ProposedUTxO.inputs = CSL.TxInputsBuilder.new();

      const all_fungibles = this.getAllTokensSorted(this.analysis.fungible);
      const all_nonfungible = this.getAllTokensSorted(this.analysis.nonfungible);

      let ideal_fungible_outputs = this.process('fungible', all_fungibles);
      let ideal_nonfungible_outputs = this.process('nonfungible', all_nonfungible);

      let mock = {
        inputs: {},
        outputs: []
      };

      let size = this.calcTxSize(mock);
      // The 2048- and 1024-byte margins below assume the Babbage limits (16384-byte transactions).
      const bail_size = this.parameters.maxTxSize - 2048;

      console.log("Parsing ideal fungibles...");
      for (const output of ideal_fungible_outputs) {
        const inputs_needed = this.findNeededInputs(output);
        if (inputs_needed === -1) {
          continue;
        }

        const output_size = this.getOutputSize(output);
        const input_size = Object.keys(inputs_needed).length * 37;

        if (size + output_size + input_size > bail_size - 1024) {
          console.log(`This output puts us over the limit, we should bail now!`);
          break;
        }

        mock.outputs.push(output);

        for (const [txid, input] of Object.entries(inputs_needed)) {
          if (mock.inputs[txid] === undefined) {
            mock.inputs[txid] = input;
          }
        }

        size = this.calcTxSize(mock);
        console.log(`Txn size is now ${size}`);

        if (size >= bail_size) {
          console.log("Parsing Fungibles. Size is too large, we should stop now!", size);
          break;
        }

      }
      size = this.calcTxSize(mock);
      console.log("Done parsing fungibles.", size);

      if (size < bail_size) {
        console.log("Parsing Nonfungibles");
        for (const output of ideal_nonfungible_outputs) {
          const inputs_needed = this.findNeededInputs(output);
          if (inputs_needed === -1) {
            continue;
          }

          const output_size = this.getOutputSize(output);
          const input_size = Object.keys(inputs_needed).length * 37;

          if (size + output_size + input_size > bail_size - 1024) {
            console.log(`This output puts us over the limit, we should bail now!`);
            break;
          }


          mock.outputs.push(output);

          for (const [txid, input] of Object.entries(inputs_needed)) {
            if (mock.inputs[txid] === undefined) {
              mock.inputs[txid] = input;
            }
          }

          size = this.calcTxSize(mock);

          if (size >= bail_size) {
            console.log("Parsing Nonfungibles. Size is too large, we should stop now!", size);
            break;
          }
        }
      }
      size = this.calcTxSize(mock);
      console.log("Done parsing nonfungibles.", size);

      if (size < (bail_size + 1024) && this.settings.rollupLovelace) {
        console.log("Rolling up ADA-only UTxO!");
        for (const utxo_input of this.analyzedUTxO) {
          if (utxo_input.output.amount.multiasset === null) {
            // Is Lovelace-only UTxO
            const tx_id = utxo_input.input.transaction_id + '#' + utxo_input.input.index;
            if (mock.inputs[tx_id] === undefined) {
              mock.inputs[tx_id] = utxo_input;
            }
          }

          size = this.calcTxSize(mock);

          if (size >= (bail_size + 1024)) {
            console.log("Rolling up. Too large. We should stop now!", size);
            break;
          }
        }
      }
      console.log("Done rolling up ADA-only UTxO!");

      console.log("Back-filling any extra tokens included by inputs!");
      this.calcTxSize(mock, true);

      for (const [txid, input] of Object.entries(mock.inputs)) {
        if (this.ProposedUTxO.inputs_json[txid] === undefined) {
          this.ProposedUTxO.inputs_json[txid] = input;
          this.ProposedUTxO.inputs.add_regular_input(
              this.changeAddress,
              CSL.TransactionInput.from_json(stringify(input.input)),
              CSL.Value.from_json(stringify(input.output.amount))
          );
          const input_coin_amt = BigInt(input.output.amount.coin);
          if (typeof this.ProposedUTxO.input_lovelace === "number") {
            this.ProposedUTxO.input_lovelace = BigInt(0);
          }
          this.ProposedUTxO.input_lovelace += input_coin_amt;
        }
      }

      this.handleBundled(mock.outputs);

      console.log(`Checking if already optimized...`, this.ProposedUTxO);
      if (this.ProposedUTxO.inputs.len() === 7 && this.ProposedUTxO.outputs.length === 0 && this.settings.rollupLovelace && this.settings.splitLovelace) {
        console.log("Wallet optimized and only split ADA-only UTxO remain?");
        this.ProposedUTxO.optimized = true;
        this.analyzingUTxO = false;
        return;
      }

      if (this.ProposedUTxO.inputs.len() === 0 && this.ProposedUTxO.outputs.length === 0) {
        console.log("Wallet optimized?", this.ProposedUTxO.inputs.len(), this.ProposedUTxO.outputs.length);
        this.ProposedUTxO.optimized = true;
        this.analyzingUTxO = false;
        return;
      }

      this.ProposedUTxO.optimized = false;

      if (typeof this.ProposedUTxO.token_keep === "number") {
        this.ProposedUTxO.token_keep = BigInt(0);
      }

      for (const output of this.ProposedUTxO.outputs_json) {
        try {
          this.ProposedUTxO.token_keep += BigInt(output.amount.coin);
        } catch (e) {
          console.error("Error attempting to add output coin amount!", e);
        }
      }

      this.analyzingUTxO = false;
    },
    getOutputSize(output) {
      // console.log(`Getting output size!`, output);
      let output_size = 64;
      const token_policies = [];

      output.forEach((token) => {
        if (!token_policies.includes(token.policy_id)) {
          output_size += token.policy_id.length / 2;
          token_policies.push(token.policy_id);
        }

        output_size += token.token_id.length / 2;
        output_size += token.quantity.toString().length;
      });

      console.log(`Output size is: ${output_size}`);

      return output_size;
    },
    calcTxSize(mock, doBackfill) {
      const max_tx = this.parameters.maxTxSize;
      const min_txn = 768;
      const min_sig = 512;
      const size_per_input = 37;
      const size_per_output = 64;
      const fee_size = 6;
      const meta_size = 32;

      const output_tokens = [];
      const balance_tokens = {};
      const backfill = {};

      const input_ct = Object.entries(mock.inputs).length;

      let txn_size = min_txn + min_sig + fee_size + meta_size;
      txn_size += input_ct * size_per_input;

      for (const tokens of mock.outputs) {
        const output_policies = [];
        txn_size += size_per_output;
        for (const token of tokens) {
          let token_size = 0;
          const asset_id = token.policy_id + '.' + token.token_id;
          if (!output_policies.includes(token.policy_id)) {
            token_size += token.policy_id.length / 2;
            output_policies.push(token.policy_id);
          }
          token_size += token.token_id.length / 2;
          output_tokens.push(asset_id);
          txn_size += token_size;
          // console.log(`Adding token from outputs... ${asset_id} ${token_size} ${txn_size}`);
        }
      }

      for (const [txid, utxo] of Object.entries(mock.inputs)) {
        if (txid) {
          // console.log(`Tx ID: ${txid}`);
        }
        if (utxo.output.amount.multiasset === null) {
          continue;
        }


        for (const [policy_id, tokens] of Object.entries(utxo.output.amount.multiasset)) {
          let policy_txn_size = policy_id.length;
          let policy_token_txn_size = 0;
          for (const [token_id, quantity] of Object.entries(tokens)) {
            const asset_id = policy_id + '.' + token_id;
            if (output_tokens.includes(asset_id)) {
              continue;
            }
            balance_tokens[asset_id] = quantity;
            policy_token_txn_size += token_id.length;

            if (backfill[policy_id] === undefined) {
              backfill[policy_id] = {};
            }
            if (backfill[policy_id][token_id] === undefined) {
              backfill[policy_id][token_id] = BigInt(0);
            }
            backfill[policy_id][token_id] += BigInt(quantity);
          }
          txn_size += (policy_txn_size + policy_token_txn_size) / 2;
        }
      }

      if ((txn_size >= max_tx || doBackfill === true) && Object.entries(balance_tokens).length) {
        const backfill_fungible = {};
        const backfill_nonfungible = {};

        let fungible_ct = 0, nonfungible_ct = 0;

        for (const [policy_id, tokens] of Object.entries(backfill)) {
          for (const [token_id, quantity] of Object.entries(tokens)) {
            if (quantity > 1n) {
              if (backfill_fungible[policy_id] === undefined) {
                backfill_fungible[policy_id] = {};
              }
              fungible_ct++;
              backfill_fungible[policy_id][token_id] = quantity;
            } else {
              if (backfill_nonfungible[policy_id] === undefined) {
                backfill_nonfungible[policy_id] = {};
              }
              nonfungible_ct++;
              backfill_nonfungible[policy_id][token_id] = quantity;
            }
          }
        }

        if (fungible_ct) {
          mock.outputs = mock.outputs.concat(this.process('fungible', this.getAllTokensSorted(backfill_fungible)));
        }

        if (nonfungible_ct) {
          mock.outputs = mock.outputs.concat(this.process('nonfungible', this.getAllTokensSorted(backfill_nonfungible)));
        }

        return this.calcTxSize(mock);
      }

      // console.log(`Done estimating size... ${txn_size}`);

      return txn_size;
    },
    estimateSize(analysis, count_input) {
      const max_tx = this.parameters.maxTxSize;
      const max_utxo = this.parameters.maxValSize;
      // One vkey witness per distinct payment credential over the inputs (101 bytes
      // each) plus the witness set's own framing.
      const signing_keys = new Set();
      for (const input of Object.values(analysis.inputs_json)) {
        signing_keys.add(signingKeyOf(input.output.address));
      }
      const min_sig = 101 * Math.max(1, signing_keys.size) + 8;
      const size_per_input = 37;
      const size_per_output = 64;
      const fee_size = 6;
      const meta_size = 32;
      const min_txn = 768;

      if (count_input !== true) {
        count_input = false;
      }

      let txn_size = max_tx - min_txn - fee_size - min_sig - meta_size;

      let inputs_size = analysis.inputs.len() * size_per_input;
      txn_size -= inputs_size;

      if (count_input) {
        let input_token_size = 0;
        for (const [key, input] of Object.entries(analysis.inputs_json)) {
          if (key) {
            //
          }
          if (input.output.amount.multiasset !== null) {
            for (const [policy, tokens] of Object.entries(input.output.amount.multiasset)) {
              input_token_size += policy.length / 2;
              for (const [token_id, quantity] of Object.entries(tokens)) {
                input_token_size += token_id.length / 2;
                input_token_size += quantity.length;
              }
            }
          }
        }
        txn_size -= input_token_size;
      }

      if (analysis.outputs_json.length === 0) {
        console.log("Don't currently have any JSON outputs?");
        txn_size -= size_per_output;
      }

      for (const output of analysis.outputs_json) {
        let output_size = size_per_output;
        if (output.amount.multiasset !== null) {
          for (const [policy, tokens] of Object.entries(output.amount.multiasset)) {
            output_size += policy.length / 2;
            for (const [token_id, quantity] of Object.entries(tokens)) {
              output_size += token_id.length / 2;
              output_size += quantity.length;
            }
          }
        }
        if (output_size > max_utxo) {
          // TODO: Write better error messages
          console.log("This UTxO is too damn big!", output_size, max_utxo);
        }
        txn_size -= output_size;
      }

      return txn_size;
    },
    makeOutput(output_tokens) {
      const MultiAsset = CSL.MultiAsset.new();
      for (const token of output_tokens) {
        const ScriptHash = CSL.ScriptHash.from_hex(token.policy_id);
        const AssetName = CSL.AssetName.new(this.fromHex(token.token_id));
        const AssetQuantity = CSL.BigNum.from_str(token.quantity.toString());
        MultiAsset.set_asset(
            ScriptHash,
            AssetName,
            AssetQuantity
        );
      }
      return CSL.TransactionOutputBuilder
          .new()
          .with_address(this.changeAddress)
          .next()
          .with_asset_and_min_required_coin_by_utxo_cost(
              MultiAsset,
              CSL.DataCost.new_coins_per_byte(
                  CSL.BigNum.from_str(String(this.parameters.coinsPerUtxoByte))
              )
          ).build();
    },
    packIn(tokens, outputs, skip_limits) {
      if (outputs === undefined) {
        outputs = [];
      }
      const repack = [];
      const output_tokens = [];
      let bundled = 0;
      let mixed_bundle = false;
      let full_bundle_size = this.settings.bundleSize;
      let mixed_bundle_size;

      if (skip_limits === true) {
        mixed_bundle_size = full_bundle_size;
      } else {
        mixed_bundle_size = Math.max(1, Math.floor(full_bundle_size / 2));
      }

      for (const policy of tokens) {
        const carry_tokens = [];

        if (bundled > 0) {
          mixed_bundle = true;
        }

        if (bundled > 0 && policy.tokens.length + bundled > mixed_bundle_size) {
          repack.push(policy);
          continue;
        }

        for (const token of policy.tokens) {
          if (mixed_bundle) {
            if (bundled >= mixed_bundle_size) {
              carry_tokens.push(token);
              continue;
            }

            output_tokens.push(token);
            bundled++;
          } else {
            if (bundled >= full_bundle_size) {
              carry_tokens.push(token);
              continue;
            }

            output_tokens.push(token);
            bundled++;
          }
        }

        if (carry_tokens.length) {
          repack.push({
            policy_id: policy.policy_id,
            tokens: carry_tokens
          });
        }
      }

      if (output_tokens.length) {
        outputs.push(output_tokens);
      }

      if (repack.length) {
        return this.packIn(repack, outputs, skip_limits);
      }

      return outputs;
    },
    process(token_type, tokens) {
      let ideal_outputs = [];
      switch (token_type) {
        case 'fungible':
          if (this.settings.isolateFungible) {
            for (const policy of tokens) {
              const policy_outputs = this.packIn([policy]);
              for (const output of policy_outputs) {
                ideal_outputs.push(output);
              }
            }
          } else {
            ideal_outputs = this.packIn(tokens);
          }
          break;
        case 'nonfungible':
          if (this.settings.isolateNonfungible) {
            for (const policy of tokens) {
              const policy_outputs = this.packIn([policy]);
              for (const output of policy_outputs) {
                ideal_outputs.push(output);
              }
            }
          } else {
            ideal_outputs = this.packIn(tokens);
          }
          break;
        default:
          throw Error("Unknown token type!");
      }
      return ideal_outputs;
    },
    resetSettings() {
      this.settings = JSON.parse(stringify(default_settings));
    }
  },
  mounted() {
    this.loadSettings();
    // Not awaited: page load does not wait for the parameters file.
    this.refreshParameters('mainnet');
    this.checkForCardano();
  },
  watch: {
    // The preprod/preview choice is made after connecting; it selects the parameters
    // file and the slot origin for the TTL.
    testnet() {
      if (this.network === 0) {
        this.refreshParameters(this.networkName);
      }
    }
  },
  created() {
    this.watchingTx = setInterval(() => this.pollPending(), PENDING_POLL_MS);
    this.clockTimer = setInterval(() => {
      if (this.pendingTx !== null) {
        this.clockNow = Date.now();
      }
    }, 1000);
  },
  beforeDestroy() {
    clearInterval(this.watchingTx);
    clearInterval(this.clockTimer);
    clearTimeout(this.discoveryTimer);
  }
};
</script>

<style>
.swal2-container {
  font-family: roboto-regular, sans-serif;
}

/* Text on the brand blue is ink (5.69:1); white is 2.66:1. */
.v-application .primary,
.v-application .primary .v-btn,
.v-application .primary .v-icon,
.v-application .v-btn.primary,
.v-application .v-btn.primary .v-icon,
.v-application .v-chip.primary,
.v-application .v-alert.primary {
  color: #262626 !important;
  caret-color: #262626 !important;
}

/* Links use the link color from the design plan (5.50:1 on white). */
.v-application a {
  color: #0a6fa3 !important;
}

/* The chosen tip amount: ink on the pale highlight, not blue text. */
.v-application .v-btn-toggle .v-btn--active,
.v-application .v-btn-toggle .v-btn--active .v-btn__content {
  color: #262626 !important;
}

/* Testnet chip: white on the stock red is 3.68:1, so use a darker red (6.57:1). */
.v-application .v-chip.red {
  background-color: #b71c1c !important;
  border-color: #b71c1c !important;
}

/* Not-found alert: outlined red text is 3.68:1, so the text is ink and the border stays red. */
.v-application .v-alert--outlined.red--text {
  color: #262626 !important;
}
.v-application .v-alert--outlined.red--text .v-alert__border {
  color: #f44336;
}

/* Dialog close button: muted ink on white (6.28:1); hover and focus go to ink. */
.swal2-popup .swal2-close {
  color: #5b6166;
}
.swal2-popup .swal2-close:hover,
.swal2-popup .swal2-close:focus {
  color: #262626;
}

/* Never let content set the page width. */
.v-btn,
.v-btn__content,
.v-alert__content,
.v-card__title,
.v-card__text {
  min-width: 0;
  max-width: 100%;
  overflow-wrap: anywhere;
}

@media (max-width: 959px) {
  .v-btn:not(.v-btn--icon):not(.v-btn--fab) {
    height: auto !important;
    min-height: 44px !important;
    min-width: 44px !important;
    padding-top: 6px;
    padding-bottom: 6px;
  }
  .v-btn .v-btn__content {
    white-space: normal;
    text-align: center;
  }
  .v-btn.wallet-btn .v-btn__content,
  .v-btn.text-start .v-btn__content {
    text-align: start;
  }
  .v-card__title .v-btn {
    margin-top: 4px;
  }
  .v-card__actions {
    flex-wrap: wrap;
    gap: 8px;
  }
  .v-card__actions > .v-btn {
    flex: 1 1 auto;
    margin: 0 !important;
  }
  .v-btn-toggle {
    flex-wrap: wrap;
    max-width: 100%;
  }
  .v-chip.v-chip--link {
    min-height: 44px;
  }
  /* switches: the input and the label are the hit area */
  .v-input--switch .v-input__slot {
    min-height: 44px;
  }
  .v-input--switch .v-label {
    min-height: 44px;
    display: inline-flex;
    align-items: center;
    flex: 1 1 auto;
  }
  .v-input--switch .v-input--selection-controls__input input[role=switch] {
    width: 44px !important;
    height: 44px !important;
    max-height: none !important;
    top: 50%;
    left: 50%;
    transform: translate(-50%, -50%);
  }
  /* slider: the whole track area takes the touch */
  .v-slider,
  .v-input__slider .v-input__slot {
    min-height: 44px;
  }
  .swal2-popup .swal2-styled,
  .swal2-popup .swal2-close {
    min-height: 44px;
    min-width: 44px;
  }
  /* links that are tap targets */
  .v-footer a,
  .v-dialog li a {
    display: inline-flex;
    align-items: center;
    min-height: 44px;
    min-width: 44px;
  }
}
</style>