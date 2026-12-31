//! The one way to the broker. Three steps come before a read: reads are not stopped (H3), a broker is connected, and it holds
//! a token. [`Gateway::open_reads`] makes them and gives the broker or the reason to refuse. The broker is private to
//! this module, so a new caller cannot reach it around the steps. The token is given out alone ([`Gateway::token_control`]): a
//! resume has it issued again (H5), and it reads nothing.

use crate::broker::{Broker, ReadFail};
use crate::engine::{Gateway, TokenControl};
use crate::ops::Refusal;
use pbl_account::code::Code;
use std::sync::{Arc, Mutex, RwLock};

/// The broker and the token behind it.
#[derive(Default)]
pub(crate) struct BrokerLink {
    broker: RwLock<Option<Arc<Broker>>>,
    token: Mutex<Option<Arc<dyn TokenControl>>>,
}

/// What a halt that stops the reads means for this opening.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ReadStops {
    Obey,
    /// Only the owner's resume: after `IP_NOT_ALLOWED` or `AUTH_INVALID` the read that proves the cause is gone is the one read
    /// H3 otherwise forbids.
    PassForResume,
}

/// Why the broker cannot be read.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ReadDenied {
    /// H3: the halt code in force that stops the reads.
    Stopped(Code),
    NotConnected,
    NoToken(ReadFail),
}

impl ReadDenied {
    /// The answer to an owner's request. `token_reason` is the request's own word for a token that cannot be had.
    pub(crate) fn refusal(self, token_reason: &'static str) -> Refusal {
        let (code, reason) = match self {
            ReadDenied::Stopped(c) => (c, "reads-stopped"),
            ReadDenied::NotConnected => (Code::BrokerUnavailable, "no-broker"),
            ReadDenied::NoToken(f) => (f.code(), token_reason),
        };
        Refusal {
            code: Some(code),
            reason,
        }
    }
}

impl Gateway {
    pub fn set_broker(&self, broker: Arc<Broker>, token: Option<Arc<dyn TokenControl>>) {
        *self.link.broker.write().unwrap() = Some(broker);
        *self.link.token.lock().unwrap() = token;
    }

    /// Leaves the gateway without a broker, as it is before keys are imported.
    pub fn disconnect_broker(&self) {
        *self.link.broker.write().unwrap() = None;
    }

    pub fn broker_connected(&self) -> bool {
        self.link.broker.read().unwrap().is_some()
    }

    /// Puts another token in front of the same broker.
    pub fn set_token(&self, token: Arc<dyn TokenControl>) {
        *self.link.token.lock().unwrap() = Some(token);
    }

    /// The token alone: it reads nothing.
    pub fn token_control(&self) -> Option<Arc<dyn TokenControl>> {
        self.link.token.lock().unwrap().clone()
    }

    /// The broker, ready to be read, unless reads are stopped. Takes the `core` lock for a moment, so the caller must not
    /// hold it.
    pub fn open_reads(&self) -> Result<Arc<Broker>, ReadDenied> {
        self.open_reads_with(ReadStops::Obey)
    }

    /// [`Gateway::open_reads`] for the check, which the owner's resume takes past a read stop.
    pub(crate) fn open_reads_with(&self, stops: ReadStops) -> Result<Arc<Broker>, ReadDenied> {
        if stops == ReadStops::Obey
            && let Some(c) = self.reads_stopped()
        {
            return Err(ReadDenied::Stopped(c));
        }
        let Some(broker) = self.link.broker.read().unwrap().clone() else {
            return Err(ReadDenied::NotConnected);
        };
        // before the first read after a start the broker client holds no token
        if let Some(t) = self.token_control() {
            t.authenticate().map_err(ReadDenied::NoToken)?;
        }
        Ok(broker)
    }
}
