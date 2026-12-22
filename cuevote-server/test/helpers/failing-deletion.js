// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// Preloaded after server-probe.js (startServer's `preload`). The database of
// the server under test refuses to delete an account, as it does while another
// process keeps it locked for too long. db.js opens ./cuevote.db in the
// server's working directory, as it does when index.js loads it.

require('../../db').deleteUser = () => {
  throw new Error('database is locked');
};
